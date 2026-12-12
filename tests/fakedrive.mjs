// Shared by the tests: not a test file itself.

// A stand-in for Google Drive: files by ID, the requests it received, and
// the `drive.file` rule that an app sees only the files it created.
export function fakeDrive({ foreign = [], account = "owner@example.test" } = {}) {
  const files = new Map(), calls = []; let n = 0;
  for (const f of foreign) files.set(f.id, { ...f, foreign: true });
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const meta = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed ?? false, md5Checksum: String((f.text ?? '').length) + ':' + [...(f.text ?? '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7), shared: f.shared ?? false, ownedByMe: true, parents: f.parents ?? [] });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input)), method = init.method ?? "GET", body = typeof init.body === "string" ? init.body : "";
    calls.push({ method, url: String(input), auth: init.headers?.Authorization ?? "", body });
    if (url.pathname === "/drive/v3/about") return json({ user: { emailAddress: account } });
    const id = url.pathname.split("/files/")[1];
    if (method === "GET" && !id) {
      const q = url.searchParams.get("q") ?? "", name = q.match(/name = '([^']*)'/)?.[1], folder = /mimeType = 'application\/vnd\.google-apps\.folder'/.test(q);
      return json({ files: [...files.values()].filter((f) => !f.foreign && f.name === name && (f.mimeType === "application/vnd.google-apps.folder") === folder).map(meta) });
    }
    if (method === "POST" && url.pathname.startsWith("/upload/")) {
      const parts = body.split(/--moneyspace-[0-9a-f]+(?:--)?\r?\n?/).filter((x) => x.trim());
      const info = JSON.parse(parts[0].split("\r\n\r\n")[1]), text = parts[1] ? parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "") : "";
      const f = { id: `file_${++n}_abcdefghij`, ...info, text }; files.set(f.id, f); return json(meta(f));
    }
    if (method === "POST") { const info = JSON.parse(body); const f = { id: `folder_${++n}_abcdefghij`, ...info }; files.set(f.id, f); return json(meta(f)); }
    const f = files.get(id);
    // A file the app did not create does not exist as far as the app can tell.
    if (!f || f.foreign) return json({ error: { status: "NOT_FOUND" } }, 404);
    if (method === "GET") return url.searchParams.get("alt") === "media" ? new Response(f.text ?? "", { status: 200 }) : json(meta(f));
    if (method === "PATCH") { f.text = body; return json(meta(f)); }
    return json({ error: { status: "INVALID_ARGUMENT" } }, 400);
  };
  return { files, calls, fetchImpl };
}
