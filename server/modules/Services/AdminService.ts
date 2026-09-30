import fs from "fs";
import path from "path";
import AdmZip from "adm-zip";
import { adminConfig } from "../../config.js";
import { DataStore } from "../Store/DataStore.js";

export class AdminService {
  private parseBase64Bundle(bundleBase64: string): Buffer {
    const normalized = bundleBase64.trim();
    if (normalized.length === 0) {
      throw new Error("EMPTY_BUNDLE_BASE64");
    }

    const approxBytes = Math.floor((normalized.length * 3) / 4);
    if (approxBytes > adminConfig.bundleMaxBytes) {
      throw new Error("BUNDLE_TOO_LARGE");
    }

    const buffer = Buffer.from(normalized, "base64");
    if (buffer.length === 0) {
      throw new Error("INVALID_BASE64_BUNDLE");
    }
    if (buffer.length > adminConfig.bundleMaxBytes) {
      throw new Error("BUNDLE_TOO_LARGE");
    }

    return buffer;
  }

  private writeBufferAtomic(filePath: string, content: Buffer): void {
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, content);
    fs.renameSync(tmpPath, filePath);
  }

  private writeTextAtomic(filePath: string, content: string): void {
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, content, "utf-8");
    fs.renameSync(tmpPath, filePath);
  }

  private parseAndValidateJson(entryName: string, content: string): void {
    try {
      JSON.parse(content);
    } catch {
      throw new Error(`INVALID_JSON_IN_BUNDLE:${entryName}`);
    }
  }

  async importConfigBundle(filename: string, bundleBase64: string, adminIp?: string): Promise<void> {
    const startMs = Date.now();
    const buffer = this.parseBase64Bundle(bundleBase64);

    await DataStore.ensureDataDir();
    const dataDir = DataStore.getDataDir();

    const rawName =
      typeof filename === "string" && filename.trim().length > 0
        ? filename.trim()
        : "config_bundle.zip";
    const baseName = path.basename(rawName);
    const safeName =
      baseName.length > 0
        ? baseName.toLowerCase().endsWith(".zip")
          ? baseName
          : `${baseName}.zip`
        : "config_bundle.zip";

    const zipPath = path.join(dataDir, safeName);
    this.writeBufferAtomic(zipPath, buffer);

    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();

    if (!entries.length) {
      throw new Error("EMPTY_ZIP_BUNDLE");
    }

    const jsonFilesToWrite: Array<{ baseName: string; content: string }> = [];

    for (const entry of entries) {
      if (entry.isDirectory) continue;
      if (!entry.entryName.toLowerCase().endsWith(".json")) continue;

      const content = entry.getData().toString("utf-8").replace(/^\uFEFF/, "");
      const jsonName = path.basename(entry.entryName);
      this.parseAndValidateJson(jsonName, content);

      jsonFilesToWrite.push({ baseName: jsonName, content });
    }

    if (!jsonFilesToWrite.length) {
      throw new Error("NO_JSON_FILES_IN_ZIP_BUNDLE");
    }

    for (const file of jsonFilesToWrite) {
      const targetPath = path.join(dataDir, file.baseName);
      this.writeTextAtomic(targetPath, file.content);
      console.log(`[AdminService] Extracted ${file.baseName} into Data directory.`);
    }

    DataStore.reloadAll();

    const fileList = jsonFilesToWrite.map((f) => f.baseName);
    const elapsed = Date.now() - startMs;
    console.log(
      `[AdminService] AUDIT: Config bundle imported ` +
      `| file="${safeName}" | extracted=${fileList.join(", ")} ` +
      `| size=${buffer.length}b | ip=${adminIp ?? "unknown"} ` +
      `| elapsed=${elapsed}ms | at=${new Date().toISOString()}`
    );
  }
}
