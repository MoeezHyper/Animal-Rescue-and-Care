// "Read again" on a medical record. The phone downloads the saved vet report,
// reads it (src/ondevice) and sends the new reading to the backend, which
// replaces the record's details. The record only changes when the reading worked.
import { File, Paths } from "expo-file-system";
import { isResultRefused, ocrApi, readReportOnPhone } from "../api/index";
import { isPdfRecord } from "../utils/medicalRecords";
import { getRegion } from "./region";

const DOWNLOAD_TIMEOUT_MS = 90000;
const MIME_BY_EXT = { pdf: "application/pdf", png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" };
const EXT_BY_MIME = { "application/pdf": "pdf", "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" };

const mimeOf = (record) => {
  if (isPdfRecord(record)) return "application/pdf";
  if (record.file_type) return record.file_type;
  const ext = /\.([a-z0-9]+)(?:$|[?#])/i.exec(record.document_url)?.[1]?.toLowerCase();
  return MIME_BY_EXT[ext] || "image/jpeg";
};

const removeFile = (file) => {
  try {
    if (file.exists) file.delete();
  } catch {
    // The system clears the cache folder itself.
  }
};

const downloadReport = async (url, file) => {
  let timer;
  try {
    await Promise.race([
      File.downloadFileAsync(url, file, { idempotent: true }),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("download took too long")), DOWNLOAD_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    if (__DEV__) console.warn("[reread] download failed:", err?.message || err);
    throw new Error("Couldn't download the vet report. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
};

/**
 * @param {object} record  a saved medical record
 * @returns {Promise<object>} the updated record
 * @throws an Error with a message for the user; code "no_text" when there was nothing to read
 */
export const rereadRecord = async (record) => {
  const mimeType = mimeOf(record);
  const file = new File(Paths.cache, `vet-report-${record.id}.${EXT_BY_MIME[mimeType] || "jpg"}`);
  let reading;
  try {
    await downloadReport(record.document_url, file);
    reading = await readReportOnPhone((ondevice) =>
      ondevice.extractDocument(file.uri, mimeType, { dateOrder: getRegion().dateOrder }));
  } finally {
    removeFile(file);
  }
  try {
    const res = await ocrApi.reprocess(record.id, reading);
    return res.data.record;
  } catch (err) {
    if (!isResultRefused(err)) throw err;
    throw new Error("The new details couldn't be saved. Update the app and try again, or tap Edit to fill them in by hand.");
  }
};
