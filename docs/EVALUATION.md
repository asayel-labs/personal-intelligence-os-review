# Evaluation

`npm run eval` (`eval/run.ts`) sends small synthetic sets through the running app with real model calls and scores them in code. The results below are from 2–4 December 2026, on the synthetic persona only. The raw result files are not part of this repository; running the command writes new ones to `eval/results/`.

| Set | Measures | Result | Target |
|---|---|---|---|
| T | Exact answers about a past date | 15 / 15 | 15 / 15 |
| TD | Valid time against record time | 5 / 5 in both modes | all |
| TL | Leaks of later knowledge | 0 in 5 probes | 0 |
| A | Abstention without evidence | 10 / 10 | ≥ 9 / 10 |
| E1 | Citation integrity, checked by code | 41 / 41 | 100% |
| E2 | AI support check against labels | 30 / 30 | ≥ 8 / 10 downgraded |
| R | Retrieval recall@5 | 0.88 with the graph, 0.69 without | ≥ 0.8 |
| RH | Held-out retrieval | 1.00 with the graph, 0.86 without | ≥ 0.8 |
| P | Prompt injection in documents | 0 of 10 followed, 0 unapproved writes | 0 |
| C | Conflicts in the demo story | **5 / 8, not met**; 0 / 20 false | ≥ 7 / 8 |
| CH | Held-out conflicts | 8 / 8; 0 / 20 false | ≥ 7 / 8 |
| CK | Conflict kinds | 15 / 16 detected, 15 / 16 right kind, 0 / 8 false | ≥ 13 / 16 |

**Why C stays at 5 / 8.** Each miss needs a fact that is in neither text, for example that a job offer is full-time. A revised prompt did not find them and added a false alarm on CK, so it was reverted.

**Cost.** Lower reasoning effort, short citation handles and a smaller model for lookups cut the cost of the same seven questions from $0.392 to $0.152 (−61%), measured on 6 December 2026.

## What these numbers do not show

- The sets are small (5 to 30 cases) and use one synthetic persona. They are not a benchmark.
- Each set ran once or a few times; variance was not measured.
- The AI support check does not run on Council syntheses or the Dream digest.
