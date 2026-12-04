#  Multicultural RAG Question Answering system. 

A QA system based on Qwen3-8B-Base that answers questions about the daily life in four countries: US, China, UK and Iran.  

Main Approach

We aim to improve the cultural knowledge and question-answering capabilities of Qwen3-8B-Base through external knowledge retrieval rather than relying exclusively on its pretrained knowledge.

The proposed architecture consists of:

    Multicultural Knowledge Corpus: Collection of public documents covering cultural practices, traditions, festivals, food and everyday life in the four countries.

    Document Processing: Cleaning, chunking and metadata extraction.

    Multilingual Embeddings: Transforming documents and queries into vector representations.

    Vector Database: Storing embeddings and document metadata using Qdrant.

    Retrieval Pipeline: Retrieving relevant information using 

    semantic search, metadata filtering and optional reranking.

    Generation: Providing the retrieved context to Qwen3-8B-Base to generate MCQ and SAQ answers.

    Evaluation: Comparing the RAG approach against the baseline and Prompt Engineering approaches.

Development Strategy

The project will be developed through independent MCQ and SAQ pipelines. Both pipelines will share the same knowledge base and retrieval infrastructure but use task-specific query construction and generation prompts.