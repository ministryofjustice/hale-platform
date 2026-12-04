// Uploading through the Media Library, and the synthetic files to upload.
// Shared by specs/all-sites/uploads.spec.js and specs/hale/upload-size.spec.js.
//
// Uploads go through wp-admin's Add New Media page (media-new.php), as an
// editor would. That page checks nothing but the size in the browser, so the
// file type is checked by WordPress on the server.

const { open } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { expect } = require("@playwright/test");

const MB = 1024 * 1024;

// The upload size limit: PHP's upload_max_filesize (opt/php/www.conf), which
// seed/seed.sh matches with the network's fileupload_max. nginx and the
// ingress accept a 400MB request, so a file at the limit gets to PHP.
// Justice theme limits Media Library uploads to 64MB.
const UPLOAD_LIMIT = { default: 400 * MB, justice: 64 * MB };

// Attachments each page has uploaded, for deleteUploads().
const uploaded = new WeakMap();

// The file types and size limit WordPress gives the uploader for this site and
// user. The Media Library prints them for its uploader in _wpPluploadSettings.
async function uploadSettings(page) {
  await page.goto("wp-admin/upload.php?mode=grid");
  return page.evaluate(() => {
    const { filters } = window._wpPluploadSettings.defaults;
    return {
      extensions: filters.mime_types[0].extensions.split(","),
      maxBytes: parseInt(filters.max_file_size, 10),
    };
  });
}

// Upload one file on media-new.php and wait for the uploader's answer:
// { uploaded: true, url } or { uploaded: false, message }. Each file gets its
// own .media-item: an Edit link (to post.php?post=<attachment ID>) and a Copy
// URL button once the attachment exists, or an error, from the server
// (.error-div) or from the browser's size check (.media-item.error).
async function uploadFile(page, file, { timeout = 30_000 } = {}) {
  if (!new URL(page.url()).pathname.endsWith("/wp-admin/media-new.php")) {
    await page.goto("wp-admin/media-new.php");
  }

  const items = page.locator("#media-items > .media-item");
  const item = items.nth(await items.count());

  const chooser = page.waitForEvent("filechooser");
  await page.locator("#plupload-browse-button").click();
  await (await chooser).setFiles(file);

  let result = null;
  await expect
    .poll(
      async () => {
        if (!(await item.count())) {
          return null;
        }
        result = await item.evaluate((el) => {
          const edit = el.querySelector("a.edit-attachment");
          if (edit) {
            return {
              uploaded: true,
              id: new URL(edit.href).searchParams.get("post"),
              url: el.querySelector(".copy-attachment-url")?.dataset.clipboardText,
            };
          }
          if (el.matches(".error") || el.querySelector(".error-div")) {
            const message = el.innerText.replace(/^\s*Dismiss\s*/, "").replace(/\s+/g, " ").trim();
            return { uploaded: false, message };
          }
          return null;
        });
        return result;
      },
      { message: `the uploader to finish with ${file.name}`, timeout },
    )
    .not.toBeNull();

  if (result.uploaded) {
    uploaded.set(page, [...(uploaded.get(page) ?? []), result.id]);
  }
  return result;
}

// Delete the attachments uploadFile() added on this page, so a reused stack
// does not fill up with test files. Through the REST API, with the nonce
// WordPress gives a logged-in user at admin-ajax.php?action=rest-nonce.
async function deleteUploads(page) {
  const ids = uploaded.get(page) ?? [];
  uploaded.delete(page);
  if (!ids.length) {
    return;
  }

  // Trimmed: anything on the network that prints whitespace ends up around it.
  const body = await (await page.request.get("wp-admin/admin-ajax.php?action=rest-nonce")).text();
  const nonce = body.trim();
  if (!/^[0-9a-f]{10}$/.test(nonce)) {
    throw new Error(`admin-ajax.php?action=rest-nonce returned ${JSON.stringify(body.slice(0, 200))}, not a nonce`);
  }

  for (const id of ids) {
    const response = await page.request.delete(`wp-json/wp/v2/media/${id}?force=true`, {
      headers: { "X-WP-Nonce": nonce },
    });
    expect(response.status(), `delete attachment ${id}`).toBe(200);
  }
}

// Bytes that PHP's fileinfo reads as plain binary (application/octet-stream).
// WordPress accepts that for any document, audio or video type, so these
// stand in for files it only stores and does not open. Pseudo-random, so
// nothing along the way can compress them smaller.
function fillerBytes(size) {
  const bytes = Buffer.alloc(size);
  let x = 0x2e2e;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    bytes[i] = x >>> 24;
  }
  return bytes;
}

// Images WordPress reads and resizes, so they must be real ones: for an image
// type, WordPress reads the file's header and refuses one that is not that
// image. The browser draws them; it has no GIF, AVIF or HEIC encoder, so those
// are fixed small images: a 1x1 GIF, an 8x8 AVIF made with PHP's imageavif(),
// and an 8x8 HEVC-coded HEIC made with libheif's heif-enc. HEIF uses the same
// bytes: WordPress identifies both by their ftyp brand, and renames a .heif
// upload to .heic.
const CANVAS_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", webp: "image/webp" };
const HEIC = Buffer.from(
  "AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAXxtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABoAABAAAAAAAAADMAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA/GlwcnAAAADcaXBjbwAAAHVodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQApQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbqrprm4CGgwIAAAAyAAAADAIRiAAEABkQBwXPBiQAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAABAAAAAQAAAAChjbGFwAAAACAAAAAEAAAAIAAAAAf///8gAAAAC////yAAAAAIAAAAQcGl4aQAAAAADCAgIAAAAGGlwbWEAAAAAAAAAAQABBYECAwWEAAAAO21kYXQAAAAvKAGvEyFkY0D4EPdn/94FbB6VXj/gbsenOyEdwNIggJtASJNdUAsWEICHdqVW3Pg=",
  "base64",
);
const FIXED_IMAGES = {
  gif: {
    mimeType: "image/gif",
    buffer: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
  },
  avif: {
    mimeType: "image/avif",
    buffer: Buffer.from(
      "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAJQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAACAAAAAgAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQABgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAALW1kYXQSAAoIGAi/aICGgMIyFxsHh4XhzTTTQoSAAJA2IJvXzaNq5LEx",
      "base64",
    ),
  },
  heic: { mimeType: "image/heic", buffer: HEIC },
  heif: { mimeType: "image/heif", buffer: HEIC },
};

async function drawImage(page, mimeType) {
  const base64 = await page.evaluate((type) => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext("2d");
    context.fillStyle = "#1d70b8";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#ffffff";
    context.font = "48px sans-serif";
    context.fillText("E2E", 110, 120);
    const url = canvas.toDataURL(type);
    // A browser that cannot encode the type falls back to PNG.
    if (!url.startsWith(`data:${type};`)) {
      throw new Error(`This browser cannot encode ${type}`);
    }
    return url.slice(url.indexOf(",") + 1);
  }, mimeType);
  return Buffer.from(base64, "base64");
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
  <rect width="320" height="200" fill="#1d70b8"/>
  <text x="110" y="120" font-size="48" fill="#ffffff">E2E</text>
</svg>
`;

// A synthetic file of the given extension, as Playwright's setFiles takes it.
async function syntheticFile(page, ext) {
  const name = `e2e-synthetic-${ext}.${ext}`;
  if (CANVAS_TYPES[ext]) {
    return { name, mimeType: CANVAS_TYPES[ext], buffer: await drawImage(page, CANVAS_TYPES[ext]) };
  }
  if (FIXED_IMAGES[ext]) {
    return { name, ...FIXED_IMAGES[ext] };
  }
  if (ext === "svg") {
    return { name, mimeType: "image/svg+xml", buffer: Buffer.from(SVG) };
  }
  if (ext === "svgz") {
    return { name, mimeType: "image/svg+xml", buffer: zlib.gzipSync(SVG) };
  }
  if (ext === "json") {
    return { name, mimeType: "application/json", buffer: Buffer.from('{"e2e": true}\n') };
  }
  return { name, mimeType: "application/octet-stream", buffer: fillerBytes(2048) };
}

// A real PNG of exactly `size` bytes: the drawn image with a private chunk of
// filler before its end, which image readers skip. Chunk type "paDd":
// ancillary, private, safe to copy.
async function pngOfSize(page, size, name) {
  const png = await drawImage(page, "image/png");
  const iend = png.length - 12;
  const padding = size - png.length - 12;
  if (padding < 0) {
    throw new Error(`A PNG cannot be smaller than ${png.length + 12} bytes`);
  }

  const typeAndData = Buffer.concat([Buffer.from("paDd"), fillerBytes(padding)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(padding);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(typeAndData));

  const buffer = Buffer.concat([png.subarray(0, iend), length, typeAndData, crc, png.subarray(iend)]);
  return { name, mimeType: "image/png", buffer };
}


// A real PNG of exactly `size` bytes, same arguments as pngOfSize,
// but, file is created and that file path is the return value.
// For file sizes that exceed Node's buffer limit.
async function pngFileOfSize(page, size, name) {
  const png = await drawImage(page, "image/png");

  const iend = png.length - 12;
  const padding = size - png.length - 12;

  const filePath = path.join(tmpdir(), name);
  const fd = await open(filePath, "w");

  try {
    await fd.write(png.subarray(0, iend));

    const length = Buffer.alloc(4);
    length.writeUInt32BE(padding);
    await fd.write(length);

    const type = Buffer.from("paDd");
    await fd.write(type);

    const chunk = Buffer.alloc(1024 * 1024, 0);
    let remaining = padding;
    let checksum = zlib.crc32(type);

    while (remaining > 0) {
      const bytes = Math.min(chunk.length, remaining);
      const data = chunk.subarray(0, bytes);
      await fd.write(data);
      checksum = zlib.crc32(data, checksum);
      remaining -= bytes;
    }

    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(checksum);
    await fd.write(crc);

    await fd.write(png.subarray(iend));
  } finally {
    await fd.close();
  }

  return filePath;
}

module.exports = {
  MB,
  UPLOAD_LIMIT,
  uploadSettings,
  uploadFile,
  deleteUploads,
  syntheticFile,
  fillerBytes,
  pngOfSize,
  pngFileOfSize,
};
