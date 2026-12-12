# Collect a paged export offline

Use the [local file checker](../../scripts/enterprise/assemble_export.py) when a buyer sends one complete export in several files. It needs Python 3.11 or later. Run the commands below from the repository root. The checker works offline without a ScaleCAD account, a vendor login or supplier prices. Only a separate **Preview import** in ScaleCAD sends the assembled file to a server and saves a record.

## Try the three-page example

Choose a new private folder. The example refuses to replace an existing folder.

```sh
python3 -I -S scripts/enterprise/assemble_export.py --example "$HOME/ScaleCAD-practice"
```

Open the printed link or double-click `review.html` inside the new `review-…` folder. Expect **Fictional practice data**, three pages, 100 distinct keys and 101 rows. Expand **Inspect the first source keys** to check that the first ID is `000001`. The last key repeats once. Keep practice records out of pricing, quality and release decisions.

To rehearse an interruption, move `page-3.csv` outside the practice folder and run the command below. It should report **Missing page 3 of 3**. Put the original file back and rerun the same command. The checker reuses the earlier review after verifying its contents.

```sh
python3 -I -S scripts/enterprise/assemble_export.py "$HOME/ScaleCAD-practice"
```

## Collect one buyer export

Ask the person who ran the export for the original files and its control report. A request can be as simple as this.

> Please send one complete UTF-8 export and its source system, snapshot ID, export time with time zone, page count, number of distinct source keys, facility IDs and mapping version. Include page numbers in the rows or send a separate list of filenames, page numbers, row counts and SHA-256 values. Please include any quantity totals by unit and amounts by currency from the report.

1. Put the original files for that snapshot in one private folder. Leave the bytes untouched. Spreadsheet software can change IDs, date formats and line endings or interpret formulas. Use the local HTML review to inspect keys.
2. Follow the [file rules](#file-rules) below. You can receive the pages in any order. Keep control files and source pages at the top level.
3. Replace the folder path below with yours. Run **setup once** and answer the prompts from the report. Use `yes` for fictional data. Use the distinct key count for **Expected rows**, excluding headers and exact duplicates. Separate multiple facility IDs with `|`. Stop and request missing values instead of guessing.

```sh
python3 -I -S scripts/enterprise/assemble_export.py --setup "$HOME/Buyer-export"
```

Setup saves `controls.csv` and checks the files. To correct a setup answer, move `controls.csv` outside the folder and repeat setup. After replacing a page, run the shorter command below.

```sh
python3 -I -S scripts/enterprise/assemble_export.py "$HOME/Buyer-export"
```

If a page is missing, duplicated, swapped, corrupt or out of scope, restore the original from that snapshot. For a hash or mapping mismatch, ask the exporter to reconcile the source and report. Never manufacture a replacement checksum to make a mismatch disappear.

Use only the folder printed by a successful run. A failed attempt leaves any earlier reviews intact. Changed inputs produce a separate review. Moving a modified review aside allows a fresh check. To undo local assembly, remove only its generated review folder. This leaves the original pages and controls in place and has no effect on any server records.

## Compare with the signed-in preview

Open the generated `review.html` and compare its controls with the independent report. It includes up to three source keys and revisions. Keep the entire folder private.

1. In an authorized workspace open **Decisions → Imports → New import**. Choose the listed source and `import.csv` from that same review folder. Use the displayed time, cursor, distinct count and allowed facilities.
2. Open **Column mapping and control totals**. Copy the version and mapping as shown. Leave blank fields empty. Enter any separate currency and quantity totals from the source report. Confirm a complete export only after comparing it with the report.
3. Select **Preview import**. Check the practice label, counts, duplicates and rejects. Open **File identity and settings**. Compare the SHA-256 with the one on the local review. Stop if anything differs. The [import review](import-verification.md) checks record types, units, dates and relationships beyond the file check.

## File rules

Use UTF-8 text with optional byte order mark, one common separator (comma, tab or semicolon) and identical headers in identical order on every page. Include `kind`, `source_key`, `revision`, `event_time` and the source-specific fields. When present, `mapping_version` must match setup, `complete` must be `true` and every nonempty `site_id` must be in scope.

| What the buyer sends | How to identify pages |
| --- | --- |
| Every row contains `page` and `expected_pages` | Use filenames like `page-1.csv`, `page-2.csv` and `page-3.csv`. Zero padding, `.tsv` and `.txt` also work. A supplied hash list adds a byte comparison. |
| Rows lack both page fields | Supply `page-hashes.csv`. The checker adds the page fields from that list and the declared total. |

Control files use commas. Each has a header followed by its records.

* `page-hashes.csv` uses `page,file,rows,sha256`. List each page once, starting at 1. Use a local filename, the number of data records including repeats and the 64 hexadecimal digits of the original file's SHA-256. This list permits custom filenames ending in `.csv`, `.tsv` or `.txt`.
* For custom columns, `mapping.csv` uses `mapping_version,column,field`. Map every header once, for example `v3,Material,source_key`. Keep page controls unchanged. Omit the reserved `ScaleCAD practice only` column from this mapping. A source field can have only one destination and each destination must be unique.

Use at most 10,000 physical records, 100 columns including any added fields, 250 facilities, 8 MB per page, 16 MB for all pages and 8 MB for the final CSV. Each control file may use up to 1 MB. Request a smaller complete scope if necessary. Combining partial snapshots can misrepresent withdrawals.

## What the evidence establishes

The checker orders pages numerically, preserves every parsed cell and repeated row, and writes a single UTF-8 comma-separated file with CRLF endings. Quoting and the preamble may change. It records each original file's hash, the final hash, counts, settings and added columns in `receipt.json`. The receipt and local HTML are unsigned.

When `compared_hashes` is false, only the declared page numbers, counts and local consistency checks support the handoff. They cannot detect every changed value. Even matching hashes can only show agreement with the supplied list. A list generated from the files after arrival cannot establish what the buyer originally sent. Neither method proves who exported the data, whether rows were omitted upstream or whether a mapping is correct.

The checker keeps the practice marker or adds one for declared training and legacy example cursors. An absent marker cannot establish that an external file is genuine. Use a separate practice folder and workspace for examples.

## Reproduce the checks

Run the [file tests](../../scripts/enterprise/test_assemble_export.py) without installing the service. The [browser exercise](../../scripts/enterprise/paged-exports-browser.mjs) also needs the [disposable lab](../../scripts/enterprise/workspace_lab.py) dependencies. It uses generated records, checks the signed-in preview and repeats it against the same isolated database.

```sh
python3 -m unittest discover -s scripts/enterprise -p test_assemble_export.py -v
proof=$(mktemp -d)
python3 scripts/enterprise/workspace_lab.py "$proof" --only paged-exports
python3 scripts/enterprise/workspace_lab.py "$proof" --only paged-exports --verify
```
