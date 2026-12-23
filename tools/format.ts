import { sourceFiles } from "./source_files.ts";
import { runCommand } from "./process_command.ts";
import { fileURLToPath } from "node:url";
/** Format Git-visible source with the pinned Oxfmt binary. */
export async function format(write: boolean): Promise<void> {
  const paths = (await sourceFiles()).filter(
    (path) =>
      /\.(?:[cm]?[jt]s|[jt]sx|jsonc?|md)$/.test(path) && !path.startsWith("tests/fixtures/"),
  );
  const result = await runCommand(
    process.execPath,
    [
      fileURLToPath(new URL("./bin/oxfmt", import.meta.resolve("oxfmt/package.json"))),
      write ? "--write" : "--check",
      ...paths,
    ],
    { output: "inherit" },
  );
  if (!result.success) throw Error("Source formatting check failed.");
}
if (import.meta.main) await format(process.argv.includes("--write"));
