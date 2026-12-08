//imports
require("dotenv").config(); //inject env variable for access-token
const fs = require("fs"); //file writing object
const path = require("path");

//path configuration for corpus generation on respective directory
const BASE_KB_DIR = path.join(__dirname, "..", "..", "..", "knowledge_base");
const seeds = require(path.join(BASE_KB_DIR, "seeds.json"));

// Mapa entre el código ISO en seeds.json y el nombre de la carpeta
const COUNTRY_FOLDERS = {
  CN: "china",
  IR: "iran",
  GB: "uk",
  US: "us",
};

//fetches wikipedia api article and returns the wikipedia object
//data.pages.extract
const fetchFunction = async (title) => {
  try {
    //base url for api consultation wikipedia
    const initialUrl = "https://en.wikipedia.org/w/api.php";

    //parameters of the query
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      prop: "extracts",
      explaintext: "1",
      redirects: "1",
      titles: title,
    });

    //final url to fetch
    const finalUrl = `${initialUrl}?${params.toString()}`;

    let options = {
      method: "GET",
      headers: {
        "User-Agent": "CulturalQAProject/1.0 (luisbaza.0519@gmail.com)",
      },
    };

    const response = await fetch(finalUrl, options);
    const data = await response.json();
    return data;
  } catch (error) {
    console.error("Error:", error);
  }
};

//method that cleanses the text from [1], {{citations}}, and multiple spaces "a   b"
const cleanText = (text) => {
  return text
    .replace(/\{\{.*?\}\}/g, "") // borra plantillas como {{cite book}}
    .replace(/\[.*?\]/g, "") // borra referencias como [1] o [citation needed]
    .replace(/\s+/g, " ") // convierte múltiples espacios/saltos en 1 solo espacio
    .trim();
};

//builds chunks of 300 words at a time and makes sure no info gets lost
//overlap:50
const createChunks = (text, maxWords = 300, overlap = 50) => {
  //text is our text that we want to cut into chunks
  //maxWords is the maximum amount of words per chunk
  //is a way of not cutting the chunk at the end of a main idea

  const words = text.split(" ");
  if (words.length <= maxWords) return [text];

  const chunks = [];
  for (let i = 0; i < words.length; i += maxWords - overlap) {
    chunks.push(words.slice(i, i + maxWords).join(" "));
    if (i + maxWords >= words.length) break;
  }
  return chunks;
};

const visitedPages = new Set();

//main function to execute
const mainFunction = async (seed) => {
  //restart variables

  let chunkCounter = 1;
  //{section: "title", text: "abcdefg..."}
  const sections = [];

  /*REQUIRED VARIABLES*/

  //the whole wikipedia object fetched, with article number, extract, etc.
  //we need to trim it still
  const data = await fetchFunction(seed.title);
  if (!data || !data.query) return; // protección por si falla la red

  //we extract the page from the site from here, its inside "extract"
  const page = Object.values(data.query.pages)[0];
  if (!page || !page.extract) return;
  if (visitedPages.has(page.pageid)) return;
  visitedPages.add(page.pageid);

  //web text only
  const extract = page.extract;

  //array that contains lines of the extract divided by "Enters"
  const lines = extract.split("\n");

  //filter array so that we can recognize skippable sections
  const stopSections = [
    "see also",
    "references",
    "sources",
    "further reading",
    "external links",
    "notes",
  ];

  //we will save the current clean lines in currentLines.
  //this represents our cleansed text ready to feed RAG
  let currentLines = "";

  //represents the title of the following text
  //initiaized as introduction since there's not an initial title at the beginning
  let currentTitle = "introduction";

  //for loop to analyze each of the lines of our extracted page
  //e.g. wikipedia
  for (const line of lines) {
    //we clean the line, if its not empty > we analyze it
    const cleanLine = line.trim();
    if (!cleanLine) continue;

    //if its a title we save it
    //and we begin a new section
    if (cleanLine.startsWith("==") && cleanLine.endsWith("==")) {
      if (currentLines.trim()) {
        //it is a new section, we save what we had previously
        sections.push({
          section: currentTitle,
          text: cleanText(currentLines),
        });
      }

      //we remove the "===" characters
      let cleanTitle = cleanLine.replaceAll("=", "").trim().toLowerCase();

      //we check whether it is something like
      //reference, see also, further reading.. which is trash
      if (stopSections.includes(cleanTitle)) {
        currentLines = "";
        break;
      }

      //change the title and clean the section
      currentTitle = cleanTitle;
      currentLines = "";

      continue;
    }

    //if it passed the filter and its not a title we save it
    //as cleansed text in our variable currentLines
    currentLines = currentLines + " " + cleanLine;
  }

  if (currentLines.trim()) {
    //if we had some text at the end after we save it if its valid text
    sections.push({
      section: currentTitle,
      text: cleanText(currentLines),
    });
  }

  const slug = seed.title.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  // "Chinese cuisine" -> "chinese_cuisine"

  //generate objects for the JSONL file for each of the index of the sections array
  for (const sec of sections) {
    if (sec.text.split(" ").length < 20) continue;

    const chunks = createChunks(sec.text);

    for (const chunk of chunks) {
      const record = {
        id: `${seed.country}_wiki_${slug}_${String(chunkCounter).padStart(3, "0")}`,
        country: `${seed.country}`,
        topic: `${seed.topic}`,
        source: "wikipedia",
        title: `${seed.title}`,
        section: sec.section,
        text: chunk,
      };

      //define path
      /*
      const COUNTRY_FOLDERS = {
          CN: "china",
          IR: "iran",
          GB: "uk",
          US: "us",
        };
       */
      const countryName = COUNTRY_FOLDERS[seed.country];
      if (!countryName) {
        console.warn(`Unknown country code: ${seed.country}`);
        return;
      }

      const outputFilePath = path.join(
        BASE_KB_DIR,
        countryName,
        "corpus.jsonl",
      );

      fs.appendFileSync(outputFilePath, JSON.stringify(record) + "\n", "utf8");
      chunkCounter++;
    }
  }

  console.log("Chunks counted: " + chunkCounter);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const run = async () => {
  //reset all of the files of the folders so that information
  //does not duplicate with the one of past articles
  for (const folder of Object.values(COUNTRY_FOLDERS)) {
    const dirPath = path.join(BASE_KB_DIR, folder);
    fs.mkdirSync(dirPath, { recursive: true }); // ensures the folder exists
    fs.writeFileSync(path.join(dirPath, "corpus.jsonl"), "", "utf8");
  }

  for (const seed of seeds) {
    await mainFunction(seed);
    await sleep(300);
  }

  console.log("generated corpus successfully!");
};

run();
