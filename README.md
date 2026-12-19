# KrishiKonnect

![PyTorch](https://img.shields.io/badge/PyTorch-own%20GPT%20from%20scratch-EE4C2C?logo=pytorch&logoColor=white) ![LLM](https://img.shields.io/badge/LLM-Gemini%20%C2%B7%20Groq%20%C2%B7%20Claude-4285F4?logo=googlegemini&logoColor=white) ![Agentic AI](https://img.shields.io/badge/Agentic%20AI-tool%20calling-8A2BE2) ![RAG](https://img.shields.io/badge/RAG-BM25%20%2B%20citations-2E7D32) ![FastAPI](https://img.shields.io/badge/FastAPI-Python%20backend-009688?logo=fastapi&logoColor=white) ![Vercel](https://img.shields.io/badge/Vercel-serverless%20Node-000000?logo=vercel&logoColor=white) ![PWA](https://img.shields.io/badge/PWA-offline%20capable-5A0FC8?logo=pwa&logoColor=white)

**An AI crop-health advisor for Indian smallholder farmers.** It is an installable PWA
with three serverless AI routes, plus **KrishiGPT**, our own language model trained from scratch,
which answers the advisor chat. Each route combines an LLM with live weather and
mandi prices for the farmer's location.

Live: https://krishi-konnect-app-odl2.vercel.app (Agronomist console: [/dashboard/](https://krishi-konnect-app-odl2.vercel.app/dashboard/))

## What it does

| Tab | What happens | Route |
|---|---|---|
| **Farmer** | Crop, stage, place and symptoms (plus an optional photo) produce a farm report. The report covers the likely problem, an honest certainty level, what to do today, organic and chemical options with doses, and which forecast days are safe to spray. | `POST /api/triage` |
| **Agronomist** | A case queue with photo-based structured diagnosis. Each case gets a differential, field checks, cultural, biological and chemical control, and escalation criteria. | `POST /api/diagnose` |
| **KrishiAI agent** | A multilingual advisor (English, Hindi, Marathi) that **decides which tools to use**: it searches the crop knowledge base (RAG), checks the 7-day weather, looks up mandi prices and safety-checks every pesticide before answering with cited sources. The tool steps are shown under each answer. Voice input and read-aloud included. | `POST /api/agent` (fallback `POST /api/chat`) |
| **Virtual Agronomist console** (`/dashboard/`) | Upload a leaf photo and pick crop, stage and state. Pixel maths measures the yellow (chlorosis) and brown (necrosis) area, a 28-state knowledge base adds the soil, season and regional threats, and four AI agents (PathoVision, RegionalGrounded, BioTherapeutic, YieldPrognostic) stream their findings into separate panels live. | `POST /api/diagnose-agentic` (Python backend) |
| **Mandi** | Live Agmarknet prices from data.gov.in. A typed place such as "Udgir" is resolved to its district. Results are cached for 6 hours, and stale data is labelled as stale. | `GET /api/mandi` |

## Core AI concepts in this project

| Concept | Where it lives | What it does |
|---|---|---|
| **LLM / Generative AI** | `api/_llm.mjs` | Gemini → Groq → Claude provider chain generates farm reports, diagnoses and advice, with schema validation and a banned-pesticide filter. |
| **RAG** | `api/_retrieval.mjs`, `api/_knowledge.mjs` | 47 curated documents (ICAR-style disease profiles with doses and pre-harvest intervals, agro-climatic regions, schemes, crop x state profiles) indexed with **BM25**. Retrieved passages go into the model's context and are cited by id, e.g. `[disease:early_blight]`. |
| **Agentic AI (tool calling)** | `api/_agent.mjs`, `api/_tools.mjs` | The model chooses tools in a loop (max 5 steps): `search_crop_knowledge`, `get_weather`, `get_mandi_prices`, `check_pesticide`. Native function calling on Gemini, OpenAI-style tools on Groq as fallback. Every step is returned as a trace. |
| **Transformer** | `model/krishigpt/` | KrishiGPT: a ~17M-parameter decoder-only transformer written from scratch in PyTorch (tokenizer, attention, pretraining, SFT, evaluation, serving). |

```
farmer question
      │
      ▼
 ┌──────────┐  decides  ┌───────────────────────┐
 │   LLM    │──────────▶│ search_crop_knowledge │──▶ BM25 over 47 docs (RAG)
 │  agent   │◀──────────│ get_weather           │──▶ Open-Meteo 7-day forecast
 │  loop    │  results  │ get_mandi_prices      │──▶ Agmarknet (data.gov.in)
 └────┬─────┘           │ check_pesticide       │──▶ India banned/restricted list
      │ final answer    └───────────────────────┘
      ▼
 answer + cited sources + tool trace + safety note
```

Tests: `tests/agent.test.mjs` drives the loop with a scripted fake LLM (tool choice, results fed back,
step cap, Groq fallback, safety warning) and checks retrieval quality on farmer phrasing.
Rebuild the corpus after editing the Python knowledge bases: `python scripts/build_knowledge.py`.

## Engineering highlights

- **Own model first.** KrishiGPT, a ~17M-parameter GPT written and trained from scratch,
  answers advisor questions. If its server is down, its answer is too short, or the answer
  names a banned pesticide, the request falls through to a hosted model.
- **Multi-provider LLM chain.** After KrishiGPT come Gemini, then Groq, then Claude, with
  automatic fallback. The structured farm reports and photo diagnoses always use the large
  hosted models. Photo requests go to vision-capable engines first. API keys stay
  on the server, and the browser only calls `/api/*`.
- **Grounded in real data.** The 7-day Open-Meteo forecast for the farmer's geocoded
  location is injected into the prompt, so spray advice names actual safe dates.
- **Safety layer.** Model output is validated against a schema. Pesticides banned or
  restricted in India are stripped from triage and diagnosis results, and chat replies
  that name one get a visible warning. Certainty is capped at "medium" when no photo
  was provided.
- **Abuse protection.** Each IP is rate-limited, inputs are size-limited and stripped
  of newlines, and images are checked for size and type.
- **Multi-agent vision console.** One Gemini 2.5 Flash call plays four specialist agents.
  Each agent writes inside its own XML tag, so the browser routes the token stream into four
  panels as it arrives. Vectorised RGB→HSV features and state ground truth go into the prompt,
  and the agent text is rendered as plain text, never HTML.
- **Offline-capable PWA.** A service worker caches the app shell and scripts, and
  serves an offline page when there is no connection.

## Architecture

```
index.html + advisor.js + farmer.js + agronomist.js        (static PWA, Chart.js)
        │  fetch /api/*
        ▼
api/  (Vercel serverless, Node 20, ES modules)
  _llm.mjs      provider chain, JSON parsing, rate limit, input hygiene
  _weather.mjs  Open-Meteo geocoding + 7-day forecast
  agent.mjs     tool-calling agent route   (_agent.mjs loop, _tools.mjs tools)
  _retrieval.mjs BM25 retrieval over _knowledge.mjs (RAG corpus)
  chat.mjs      plain advisor chat (fallback, KrishiGPT)
  triage.mjs    farmer report  (+ banned-pesticide list)
  diagnose.mjs  agronomist diagnosis
  mandi.mjs     Agmarknet prices with caching
```

`model/krishigpt/` contains the from-scratch model: tokenizer, transformer, pretraining and SFT,
evaluation, a Kaggle notebook, and `serve.py`, the model server the app calls.

`dashboard/` is the Virtual Agronomist console, merged from the earlier
KrishiAI-Virtual-Agronomist-Portal repo. It is served by Vercel at `/dashboard/` and talks to the Python backend.

`backend-python/` is a self-hosted FastAPI backend with JWT auth, Firebase visit tracking,
and the agronomist routes in `backend-python/agronomist/` (pixel features, 28-state knowledge
base, multi-agent streaming). The farmer app on Vercel does not need it; the console does.

## Run locally

```bash
npm test                    # 20 API tests, no keys or network needed
npm run check               # syntax-check every script
npx vercel dev              # serves the app and /api on http://localhost:3000
```

## Environment variables (Vercel → Settings → Environment Variables)

| Name | Needed | Where to get it |
|---|---|---|
| `GEMINI_API_KEY` | At least one LLM key is required | aistudio.google.com (free tier) |
| `GROQ_API_KEY` | Optional backup | console.groq.com (free tier) |
| `ANTHROPIC_API_KEY` | Optional | console.anthropic.com |
| `DATA_GOV_IN_API_KEY` | Recommended for live mandi prices | data.gov.in → My Account |
| `KRISHIGPT_URL` | To use KrishiGPT | URL of your `serve.py` deployment (for example a Hugging Face Space) |
| `KRISHIGPT_TOKEN` | Recommended with KrishiGPT | Any long random string; set the same value on the model server |

Weather needs no key. Redeploy after you change any variable.

To check that a deployment works, open `GET /api/chat`. It lists the AI engines the
server has configured.

## KrishiGPT: train and deploy

1. Train it on Kaggle: upload `model/krishigpt/KrishiGPT_Kaggle.ipynb`, choose a T4 GPU and
   select **Run All** (about 1 to 1.5 hours). Download `sft_best.pt` and `krishi_tok.model`.
2. Serve it: put them in `model/krishigpt/out/` and `model/krishigpt/data/`, then deploy the
   `Dockerfile` as a free Hugging Face Space (Docker, CPU).
3. Connect it: set `KRISHIGPT_URL` and `KRISHIGPT_TOKEN` in Vercel and redeploy. KrishiGPT then
   appears first in the advisor's engine bar.

```bash
cd model/krishigpt && pytest -q    # 7 tests: model shapes, training step, generation, server
```

Fill in the comparison table in `model/krishigpt/README.md` after training. The results are
what make this model worth showing.

## Optional Python backend

```bash
cd backend-python
pip install -r requirements.txt
set JWT_SECRET=<long random string>    # Linux/macOS: export JWT_SECRET=...
set GEMINI_API_KEY=<your key>          # needed for the agronomist console
uvicorn main:app --reload
pytest -q
```

Open `/dashboard/?api=http://127.0.0.1:8000` to point the console at a local backend
(the choice is remembered). Without `?api=` it uses the deployed backend at https://krishikonnect-api.onrender.com (Render free plan: the first request after idle takes ~30-60 s).

## Project report

`docs/project-report.html` is a write-up of the project's design.
