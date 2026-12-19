# Making the book

1. **Preview it:** Admin → Book & exports → Preview the book. "Print check" marks photos that are too small to print well. The title, dedication, foreword, chapter names and order are in Settings, and you can arrange memories by hand.
2. **Make the PDF** on your own computer. The server doesn't run a browser, so this uses Edge or Chrome on yours. Make a backup token in Admin → People first.

   ```bash
   npm install
   npm run book -- --site https://memorial.example.org --token rmb_… --trim kdp --cover
   ```

   | Option | What it does |
   |---|---|
   | `--trim kdp`, `lulu` or `letter` | Amazon KDP 6×9, Lulu 6×9, or letter paper for printing at home |
   | `--edition public` or `family` | Family includes the family-only memories whose authors agreed to the book |
   | `--cover` | Also makes the cover, with the spine sized to the number of pages |
   | `--paper cream` or `white` | The paper, for the width of the spine |
   | `--large` | Larger type |
   | `--bleed` | Adds the printer's bleed |

3. **Order one printed copy and read it** before ordering more.
4. Upload the PDF in Book & exports, so it's kept with the archive. "Tell people the book is ready" emails everyone who asked to know, once each.

Only memories whose authors said yes to the book are in it. They shared them for the family, so please give the book away or sell it at cost.
