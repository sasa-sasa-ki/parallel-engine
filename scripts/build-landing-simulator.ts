import { readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { Script } from "node:vm";

const root = new URL("../", import.meta.url);
const pieces = [];
for (const path of ["src/usage-observation.ts", "src/safe-landing.ts"]) {
  const source = await readFile(new URL(path, root), "utf8");
  const script = stripTypeScriptTypes(source.replaceAll("\r\n", "\n"));
  pieces.push(script.replace(/^import .*\n/gm, "").replace(/^export /gm, "").replace(/[ \t]+$/gm, ""));
}
const template = await readFile(new URL("plugin/token-compression/skills/token-compression/assets/simulator.html", root), "utf8");
const html = template.replace("/* LANDING_POLICY */", () => pieces.join("\n"));
new Script(html.slice(html.indexOf("<script>") + "<script>".length, html.indexOf("</script>")));
if (process.argv[2]) await writeFile(process.argv[2], html, "utf8");
else process.stdout.write(html);
