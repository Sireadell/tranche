# Single-file test page (DeWEB candidate)

`tranche-test.html` is the Test a chip page as one file: the styles, rule compiler, evaluator, Chip Check and wiring picture are inside it, and it makes no network calls. It opens from disk, and it is the file a site store such as DeWEB would hold.

Rebuild it with `node app/deweb/build.cjs` (it fails if the file passes 300 KB or contains any outside link). Today it is about 92 KB.

## What is and is not verified

| Item | Status |
|---|---|
| The file opens and runs all three templates with no network and no console errors | Checked in a browser |
| That X Layer DeWEB exists and supports X Layer | Seen only in a third-party post (Binance Square), not in any TapeOut or X Layer document |
| The upload steps (open a container, putFile, appendChunk, bind) | Not found in any official document |
| Fees and limits for storing a file | Unknown |

For that reason there is no publish script yet.
