# sleepkit golden fixtures

These JSON files are outputs of the retired Python Sleep runtime (`sleep/sleepkit`). The Node tests compare the Node port (`src/sleep/`) against them, so the tests no longer need `python3`.

They were recorded once from piglet commit `1aae4b2` (the source tree before the comparison tests changed), with Python 3.15.3 on macOS. Each file came from the old `PI_MEMORY_PYTHON_PARITY=1` branch of the test that reads it. The Python result was written as JSON. Every temporary Sleep home path was replaced with `<HOME>`, and `tests/sleepkit-fixtures.ts` turns it back into a native path.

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

## Keep the baseline fixed

Keep these eight files and their original inputs together. They document the Python behavior, not the current Node implementation. For an intentional change, add a separate Node test that explains the new expectation. Do not edit the saved JSON to make a failing test pass.

## Verify the original results

The original comparison suite passed all 23 tests on macOS with Python 3.15.3. All eight Python results matched these files after the normalization below. Normal tests do not require Python.

For a manual audit, use a checkout with the original commit in its Git history. From the repository root with workspace dependencies installed, extract the old package outside the checkout. Do not point it at a live Sleep store.

```bash
audit=$(mktemp -d)
git archive 1aae4b29bcd7e6db5a8aadbc49c90af615150013 packages/pi-memory | tar -x -C "$audit"
ln -s "$PWD/node_modules" "$audit/node_modules"
mkdir "$audit/home" "$audit/out"
(
  cd "$audit/packages/pi-memory" || exit 1
  env -i PATH="$PATH" HOME="$audit/home" TMPDIR="${TMPDIR:-/tmp}" PI_MEMORY_PYTHON_PARITY=1 \
    ../../node_modules/.bin/vitest run tests/node-{read,capture,consolidate,recall,candidates}.test.ts
)
```

This Bash command compares the old Node and Python implementations, not the saved JSON. For a direct comparison, instrument the extracted tests before running them. At each assertion in the table, save the Python value to the corresponding file under the temporary `out/` directory. For capture, save `read(pythonHome)`. For recall, save `JSON.parse(baseline)`. For consolidation, save the complete result before destructuring it.

Compare parsed JSON, not formatting. Replace the test's temporary store root with `<HOME>` in the new output. For `candidates-add-refuse`, replace the generated candidate ID everywhere, including the refusal message, with the same placeholder on both sides. Ignore `ts` and `reviewed` in the two metadata objects. For `consolidate-distill`, ignore only the date prefix of each filename in `report.pruned.moved`. The remaining byte count depends on the length of the temporary path. If it differs, check the paths and archived rows rather than changing the fixture.

Remove the temporary audit directory after comparison. Do not copy the old runtime into the package.
