// The evidence Starwish's judge reads: it sees only text, the job log and result.md. Pass in what was read back
// from the written files (their sizes, a zip's entries, what each check found), never what the job meant to write.

const sized = (name, bytes) => `  ${name}  ${bytes} bytes`;

/** facts (optional): [{ name, value }]; files: [{ path, bytes }]; checks: [{ name, pass }]; zipEntries: [{ name, bytes }] when a zip was written. */
export function evidenceBlock({ files, checks, zipEntries, facts }) {
  return [
    'EVIDENCE (read back from the written files)',
    ...(facts ? [`Facts (${facts.length}):`, ...facts.map((f) => `  ${f.name}: ${f.value}`)] : []),
    `Files (${files.length}):`,
    ...files.map((f) => sized(f.path, f.bytes)),
    ...(zipEntries ? [`Zip entries (${zipEntries.length}):`, ...zipEntries.map((e) => sized(e.name, e.bytes))] : []),
    `Checks (${checks.length}):`,
    ...checks.map((c) => `  ${c.name}: ${c.pass === true ? 'pass' : 'FAIL'}`),
  ].join('\n');
}
