import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

export const uploadRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "uploads");
export const imgDir = path.join(uploadRoot, "images");
export const fileDir = path.join(uploadRoot, "files");
fs.mkdirSync(imgDir, { recursive: true });
fs.mkdirSync(fileDir, { recursive: true });
