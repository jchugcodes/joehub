// Used by .github/workflows/release.yml. Reads a commit message on stdin and,
// when it names a pull request, prints "tag=" and "title=" lines for
// $GITHUB_OUTPUT and writes the release notes to the file given as the first
// argument. Prints nothing for a commit without a pull request number.
import { readFileSync, writeFileSync } from "node:fs";
import { releaseFor } from "../lib/version.mjs";

const notesPath = process.argv[2];
if (!notesPath) {
  console.error("usage: release-info.mjs <notes-file> < commit-message");
  process.exit(2);
}

const release = releaseFor(readFileSync(0, "utf8"));
if (release) {
  writeFileSync(notesPath, release.notes);
  process.stdout.write(`tag=${release.tag}\ntitle=${release.title}\n`);
}
