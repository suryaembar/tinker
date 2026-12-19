# Tinker

A Chrome extension that makes extensions. Describe what you want, watch the code being written, try it on the page, and keep it.

**[Watch the demo](https://youtu.be/BikNF1POKyY)**

## Set up

1. Open `chrome://extensions` (Chrome 135 or newer), turn on **Developer mode**, choose **Load unpacked** and pick the `extension` folder.
2. Click the Tinker icon, pick a model and paste its API key: [Gemini 3.8 Flash](https://aistudio.google.com/apikey) has a free tier, [GPT-6 Luna](https://platform.openai.com/api-keys) needs account credit.
3. Turn on **Allow User Scripts** when Tinker asks, so Chrome can run what it makes.

## How it works

1. **Stream:** the reply appears while it arrives (`extension/lib/providers.js`, `partial.js`).
2. **Schema:** the model must return JSON with a name, description, sites, CSS and JavaScript (`schema.js`).
3. **Validate:** every reply is checked against the schema, along with its site patterns and JavaScript syntax (`validate.js`).
4. **Retry once:** if a check fails, the error goes back to the model for one more try (`generate.js`).

## Results

Ten tasks, run once on each model. The generated code runs in a real browser, and the page has to do what was asked.

| Model | Task success | Valid JSON, first try | Valid JSON, after retry | Median latency | Slowest | Median time to first text | Avg cost per task |
|---|---|---|---|---|---|---|---|
| Gemini 3.8 Flash (baseline) | 10/10 (100%) | 10/10 (100%) | 10/10 (100%) | 3.2s | 61.8s | 3.0s | $0.00125 |
| GPT-6 Luna | 10/10 (100%) | 10/10 (100%) | 10/10 (100%) | 1.4s | 4.1s | 0.6s | $0.00018 |

Neither model needed the retry. Costs are list prices. [Full results](results/results.md)

## Run it yourself

```sh
npm install && npx playwright install chromium
npm test              # unit tests
npm run test:e2e      # the extension in a real browser, with faked replies
cp .env.example .env  # add your API keys
npm run eval          # the ten tasks on both models
```

## Safety

- Nothing runs until you press **Try** or **Add**. Read the code first: Tinker's warnings are only simple text checks.
- With **Build it for** this site on, an outline of the page goes to the model, including some of its text. Turn it off on private pages.
- API keys are stored unencrypted in your browser and sent only to their own provider.
