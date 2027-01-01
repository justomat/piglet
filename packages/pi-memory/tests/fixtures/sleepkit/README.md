# sleepkit golden fixtures

These JSON files are outputs of the retired Python Sleep runtime (`sleep/sleepkit`). The Node tests compare the Node port (`src/sleep/`) against them, so the tests no longer need `python3`.

They were recorded once from piglet commit `1aae4b2` (the last commit that shipped `sleep/sleepkit`), with Python 3.15.3 on macOS. Each file came from the old `PI_MEMORY_PYTHON_PARITY=1` branch of the test that reads it. The Python result was written as JSON. Every temporary Sleep home path was replaced with `<HOME>`, and `tests/sleepkit-fixtures.ts` turns it back into a native path.

| File | Test | Python call |
| --- | --- | --- |
| `read-search-tag.json` | `node-read.test.ts` | `python3 -m sleepkit.search --json --tag "#VPN" --project <HOME>/project/sub VPN` |
| `read-search-archive.json` | `node-read.test.ts` | `python3 -m sleepkit.search --json --archive --project <HOME>/project/sub VPN` |
| `read-t2context.json` | `node-read.test.ts` | `python3 -m sleepkit.t2context` |
| `capture-store.json` | `node-capture.test.ts` | `sleepkit.store.capture` for each input, then the buffer and quarantine read back without `id`/`ts` |
| `recall.json` | `node-recall.test.ts` | `sleepkit.recall_mcp.recall("VPN", pi=<HOME>/pi)` |
| `candidates-add-refuse.json` | `node-candidates.test.ts` | `store.add_candidate`, `store.set_status(..., "refused")`, then `store.add_candidate` of a paraphrase |
| `consolidate-parser.json` | `node-consolidate.test.ts` | `consolidate.split_blocks` and `consolidate.parse_stdout` over the parser inputs |
| `consolidate-distill.json` | `node-consolidate.test.ts` | `consolidate.distill(session="mixed", archive=True)` with a stubbed model and store |

The tests ignore the volatile fields (`id`, `ts`, `reviewed`, `pruned.moved`). If you change a test input, the Python runtime is no longer available to record new output. Update the fixture by hand, and only when the Node behavior change is intended.
