// imports
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// path configuration
const BASE_KB_DIR = path.join(__dirname, "..", "..", "..", "knowledge_base");
const seeds = require(path.join(BASE_KB_DIR, "seeds.json"));

// Mapa entre el código ISO en seeds.json y el nombre de la carpeta
const COUNTRY_FOLDERS = {
  CN: "china",
  IR: "iran",
  GB: "uk",
  US: "us",
};

// Secciones de ruido / boilerplate al final de artículos de Wikipedia
const STOP_SECTIONS = new Set([
  "see also",
  "references",
  "sources",
  "further reading",
  "external links",
  "notes",
  "bibliography",
  "citations",
  "gallery",
]);

// --- 1. FETCHING ---
const fetchFunction = async (title) => {
  try {
    const initialUrl = "https://en.wikipedia.org/w/api.php";
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      prop: "extracts|info",
      inprop: "url",
      explaintext: "1",
      redirects: "1",
      titles: title,
    });

    const finalUrl = `${initialUrl}?${params.toString()}`;
    const response = await fetch(finalUrl, {
      method: "GET",
      headers: {
        "User-Agent": "CulturalQAProject/1.0 (luisbaza.0519@gmail.com)",
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} al consultar "${title}"`);
    }

    return await response.json();
  } catch (error) {
    console.error(`Error fetching "${title}":`, error.message);
    return null;
  }
};

// --- 2. NORMALIZATION & CLEANING ---
const normalizeText = (text) => {
  return text
    .normalize("NFC") // Consistencia UTF-8
    .replace(/\r\n/g, "\n") // Saltos de línea estándar
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, " ") // Caracteres invisibles y non-breaking spaces
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/—|–/g, "-");
};

const cleanText = (text) => {
  return normalizeText(text)
    .replace(/<[^>]*>/g, "") // Remueve etiquetas HTML residuales
    .replace(/\{\{[\s\S]*?\}\}/g, "") // Borra plantillas {{cite ...}}
    .replace(/\[\d+\]|\[citation needed\]|\[edit\]|\[note \d+\]/gi, "") // Referencias típicas de Wiki
    .replace(/\(listen\)/gi, "") // Boilerplate de pronunciación
    .replace(/[ \t]+/g, " ") // Múltiples espacios/tabs -> 1 espacio
    .replace(/\n{3,}/g, "\n\n") // Más de 2 saltos -> 2 saltos (conserva párrafos para recursive chunking)
    .trim();
};

const countWords = (text) => {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
};

// --- 3. RECURSIVE CHUNKING ---
const recursiveSplit = (
  text,
  maxWords = 300,
  separators = ["\n\n", "\n", /(?<=[.!?])\s+/, " "],
) => {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (countWords(trimmed) <= maxWords) return [trimmed];
  if (separators.length === 0) return [trimmed];

  const [currentSep, ...nextSeps] = separators;
  const parts = trimmed
    .split(currentSep)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length <= 1) {
    return recursiveSplit(trimmed, maxWords, nextSeps);
  }

  const joiner = typeof currentSep === "string" ? currentSep : " ";
  const chunks = [];
  let current = "";

  for (const part of parts) {
    const candidate = current ? `${current}${joiner}${part}` : part;
    if (countWords(candidate) <= maxWords) {
      current = candidate;
    } else {
      if (current) {
        chunks.push(current);
        current = "";
      }
      if (countWords(part) > maxWords) {
        chunks.push(...recursiveSplit(part, maxWords, nextSeps));
      } else {
        current = part;
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
};

const applyOverlap = (chunks, overlapWords = 50) => {
  if (chunks.length <= 1 || overlapWords <= 0) return chunks;

  const result = [chunks[0]];
  for (let i = 1; i < chunks.length; i++) {
    const prevWords = chunks[i - 1].split(/\s+/);
    const overlap = prevWords.slice(-overlapWords).join(" ");
    // Evita duplicar si el chunk actual ya empieza con ese texto
    const merged = chunks[i].startsWith(overlap)
      ? chunks[i]
      : `${overlap} ${chunks[i]}`;
    result.push(merged.trim());
  }
  return result;
};

const createChunks = (text, maxWords = 300, overlapWords = 50) => {
  const rawChunks = recursiveSplit(text, maxWords);
  // Para la lectura final en RAG, colapsamos saltos sobrantes a espacio limpio
  const flattened = rawChunks.map((c) => c.replace(/\s+/g, " ").trim());
  return applyOverlap(flattened, overlapWords);
};

// --- 4. QUALITY ASSESSMENT & VALIDATION ---
const assessQuality = (text) => {
  const words = countWords(text);
  const startsClean = /^[A-Z0-9"'(]/.test(text.trim());
  const endsWithPunctuation = /[.!?]["')]*$/.test(text.trim());
  const hasLetters = /[a-zA-Z]{3,}/.test(text);

  let score = 0;
  if (words >= 30) score += 0.35;
  else if (words >= 15) score += 0.15;

  if (startsClean) score += 0.2;
  if (endsWithPunctuation) score += 0.25;
  if (hasLetters) score += 0.2;

  return {
    quality_score: Number(score.toFixed(2)),
    has_complete_sentences: startsClean && endsWithPunctuation,
  };
};

const hashText = (text) => {
  return crypto
    .createHash("sha256")
    .update(text.toLowerCase().replace(/\s+/g, " ").trim())
    .digest("hex")
    .slice(0, 16);
};

// Control global de deduplicación
const visitedPages = new Set();
const seenChunkHashes = new Set();

// --- 5. MAIN PIPELINE ---
const mainFunction = async (seed) => {
  const data = await fetchFunction(seed.title);
  if (!data || !data.query || !data.query.pages) return 0;

  const page = Object.values(data.query.pages)[0];
  if (!page || page.missing !== undefined || !page.extract) return 0;

  // Deduplicación a nivel de artículo
  if (visitedPages.has(page.pageid)) return 0;
  visitedPages.add(page.pageid);

  const countryName = COUNTRY_FOLDERS[seed.country];
  if (!countryName) {
    console.warn(`Unknown country code: ${seed.country}`);
    return 0;
  }

  // Parsing de secciones respetando jerarquía (== y ===)
  const lines = normalizeText(page.extract).split("\n");
  const sections = [];
  let currentLines = [];
  let currentTitle = "introduction";

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      // Mantiene separación de párrafos para recursive chunking
      if (currentLines.length && currentLines[currentLines.length - 1] !== "") {
        currentLines.push("");
      }
      continue;
    }

    const headingMatch = line.match(/^(=+)\s*(.*?)\s*\1$/);
    if (headingMatch) {
      if (currentLines.join("\n").trim()) {
        sections.push({
          section: currentTitle,
          text: cleanText(currentLines.join("\n")),
        });
      }

      const cleanTitle = headingMatch[2].trim().toLowerCase();
      if (STOP_SECTIONS.has(cleanTitle)) {
        currentLines = [];
        break;
      }

      currentTitle = cleanTitle || "untitled_section";
      currentLines = [];
      continue;
    }

    currentLines.push(line);
  }

  if (currentLines.join("\n").trim()) {
    sections.push({
      section: currentTitle,
      text: cleanText(currentLines.join("\n")),
    });
  }

  const slug = page.title.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const outputFilePath = path.join(BASE_KB_DIR, countryName, "corpus.jsonl");
  const fetchedAt = new Date().toISOString();

  let docChunkCounter = 0;

  for (const sec of sections) {
    // Validación: descartar secciones vacías o muy cortas
    if (!sec.text || countWords(sec.text) < 20) continue;

    const chunks = createChunks(sec.text, 300, 50);

    for (let i = 0; i < chunks.length; i++) {
      const chunkText = chunks[i];
      const wordCount = countWords(chunkText);

      // Validación de contenido mínimo
      if (wordCount < 15) continue;

      // Deduplicación a nivel de chunk
      const contentHash = hashText(chunkText);
      if (seenChunkHashes.has(contentHash)) continue;
      seenChunkHashes.add(contentHash);

      const { quality_score, has_complete_sentences } =
        assessQuality(chunkText);

      // Enriquecimiento de metadata para RAG / Qdrant
      const record = {
        id: `${seed.country}_wiki_${slug}_${String(docChunkCounter + 1).padStart(3, "0")}`,
        chunk_index: docChunkCounter,
        section_chunk_index: i,
        total_chunks_in_section: chunks.length,
        word_count: wordCount,
        char_count: chunkText.length,
        country: seed.country,
        category: seed.topic,
        topic: seed.topic,
        source: "wikipedia",
        language: "en",
        title: `${page.title} - ${sec.section}`, // Título enriquecido con la sección
        article_title: page.title,
        section: sec.section,
        url: page.fullurl || `https://en.wikipedia.org/?curid=${page.pageid}`,
        page_id: page.pageid,
        fetched_at: fetchedAt,
        quality_score,
        has_complete_sentences,
        content_hash: contentHash,
        text: chunkText,
      };

      fs.appendFileSync(outputFilePath, JSON.stringify(record) + "\n", "utf8");
      docChunkCounter++;
    }
  }

  console.log(`[${seed.country}] "${page.title}" -> ${docChunkCounter} chunks`);
  return docChunkCounter;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const run = async () => {
  for (const folder of Object.values(COUNTRY_FOLDERS)) {
    const dirPath = path.join(BASE_KB_DIR, folder);
    fs.mkdirSync(dirPath, { recursive: true });
    fs.writeFileSync(path.join(dirPath, "corpus.jsonl"), "", "utf8");
  }

  let totalChunks = 0;
  for (const seed of seeds) {
    totalChunks += await mainFunction(seed);
    await sleep(300);
  }

  console.log(`Generated corpus successfully! Total chunks: ${totalChunks}`);
};

run();
