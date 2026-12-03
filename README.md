# Quorum

Quorum is a multi-agent pipeline built as a LangGraph `StateGraph`. You give it a decision. A planner splits it into four tasks, workers run where the dependencies allow, a judge accepts or sends a draft back, and a settle step records every failure and chooses the recovery.

[![A Browser run: Wikipedia answers the question, then a metadata address is refused](public/browser-demo.jpg)](public/browser-demo.mp4)

That still is from a 30-second run of the Browser agent. Open the video to watch it search, read the Wikipedia page, answer from that page, and refuse a metadata address.

## The graph

```
START → plan
plan → Send(worker) for frame and survey, which share one super-step
     → plan again, once, if the plan is invalid
     → abort if the second plan is still invalid
worker → judge → settle
settle → Send(worker) to retry, revise, or start a task whose dependencies just cleared
      → synthesize when at least one task was accepted
      → abort when nothing was accepted
```

Workers do not share a draft. Each `Send` carries one assignment. Their writes land in `outputs`, `judgments`, and `failures` through reducers, so a parallel super-step can append instead of overwriting. A worker that times out returns an error record. It does not throw, so the other worker in that super-step still finishes.

Recovery is explicit:

| What happened | What the graph does |
| --- | --- |
| The plan is invalid | Replan once, then abort |
| A worker times out or throws, and an attempt remains | Retry |
| The judge scores a draft under 0.72, and an attempt remains | Revise, with the critique attached |
| Attempts are used up | Dead-letter that task |
| A task depends on a dead or blocked task | Block it, and do not run it |
| Nothing was accepted | Abort |
| Some tasks were accepted and some were not | Synthesize a partial answer |

With **Inject faults** on, the first survey attempt times out and the first stress draft omits the Evidence section the judge requires. Both are marked injected in the ledger. The retry and the revision are ordinary edges, not a special case in the UI.

Frame and survey have no dependencies, so they run together. Stress waits on survey. Recommend waits on frame and stress. If survey dies, stress and recommend are blocked and the answer is built from frame alone.

## Run it

```bash
npm install
npm run dev
```

Open the app and run a decision. The three starters exercise the sample model, which is deterministic and needs no key. `npm test` runs the graph: parallel overlap, retry, revision, blocked dependents, replan, and abort.

The Browser page needs Chromium once: `npx playwright install chromium`.

## Browser

`/browse` is a separate agent. It takes a question, searches Wikipedia when you do not paste a link, and opens the page in Chromium. The answer is taken from the text on the page. It opens public `http` and `https` pages on ports 80 and 443 only. Local addresses, private networks, link-local metadata addresses, embedded passwords, and other ports are refused. It does not sign in or submit forms.

A live model is used for that answer only when a signed-in person is running it and a model key is set. Otherwise the answer is quoted from the page. One model call at most, after the pages have been read.

The sample model is the fallback, including for anyone who is not signed in. A live model runs only when `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is set and the request carries a signed-in person from the published host. OpenAI is preferred when both are set. Optional model names: `OPENAI_MODEL` (default `gpt-4o-mini`) and `ANTHROPIC_MODEL` (default `claude-3-5-haiku-latest`). Keys are read from the environment and are never written into the repository or sent to the browser.
