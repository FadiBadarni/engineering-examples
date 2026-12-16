# A PDF can look right and lose eight pieces of text

My degree is visible at the bottom of [this one-page CV](https://www.prime-systems.co.il/Fadi-Badarni-CV.pdf). In a copy with a single byte changed, the degree disappears from Poppler’s structural reading. It still appears on the page.

| Check | Published CV | One-byte control |
| --- | --- | --- |
| Page rendered at 180 dpi | 1,488 × 2,105 | Identical pixels |
| Link targets | 8 | Same 8, in order |
| Degree in the structure tree output | Present | Missing |
| Diagnostics mentioning `Strong` | 0 | 8 |

## Run it

Use JDK 17 or newer with `pdfinfo` and `pdftoppm` on your path. I tested with JDK 26 and Poppler 26.11.0. Download the CV above, then run this from the same directory as [CheckPdfRoles.java](CheckPdfRoles.java).

```sh
java CheckPdfRoles.java Fadi-Badarni-CV.pdf
```

The program checks the file’s SHA-256 before it runs. It uses temporary copies and makes no network requests. If the CV changes, it will stop. A different Poppler version may read the tags differently.

## What changed

The browser export uses `/Strong` for emphasis. The export step keeps those tags and maps them to `/Span` in the PDF 1.4 document’s structure tree. To isolate the effect, I changed the last byte of `/RoleMap` to make the key `/RoleMaX` in the control. Every other byte, including every object offset, stayed the same.

Both runs of `pdfinfo -struct-text` returned exit code zero. The control printed eight diagnostics and skipped eight text runs, including the degree and “13,307 essays”. Checking the exit code alone would have missed this.

The [comparison](CheckPdfRoles.java) checks rendered pixels, URLs and the order of the remaining text. It tests this file with this reader. It cannot establish PDF/UA conformance or what a particular screen reader or hiring platform will do.

Codex assisted with the export changes, Java test and write-up.
