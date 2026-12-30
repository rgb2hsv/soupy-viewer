// Writes the page with its styles and scripts in it, as one file to put in another program: node scripts/single-file.mjs <out.html>
import { readFileSync, writeFileSync } from "node:fs";

const read = file => readFileSync(new URL(`../docs/${file}`, import.meta.url), "utf8");
export function singleFile() {
  return read("index.html")
    .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, file) => `<style>\n${read(file)}</style>`)
    .replace(/<script src="([^"]+)"><\/script>/g, (_, file) => {
      const text = read(file);
      if (text.includes("</script")) throw new Error(`${file} has a </script in it, which would end it early`);
      return `<script>\n${text}</script>`;
    })
    .replace(/<script type="text\/plain" id="([^"]+)" data-src="([^"]+)"><\/script>/g, (_, id, file) => {
      const text = read(file);
      if (text.includes("</script")) throw new Error(`${file} has a </script in it, which would end it early`);
      return `<script type="text/plain" id="${id}">\n${text}</script>`;
    });
}
if (process.argv[1] && import.meta.url.endsWith("/single-file.mjs") && process.argv[1].endsWith("single-file.mjs")) {
  if (!process.argv[2]) { console.error("usage: node scripts/single-file.mjs <out.html>"); process.exit(1); }
  writeFileSync(process.argv[2], singleFile());
}
