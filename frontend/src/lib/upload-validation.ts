export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
// Keep in sync with the browser extractors (client-extractors.ts) that can index these types.
export const ALLOWED_EXTENSIONS = [".pdf", ".docx", ".txt", ".py", ".java", ".js", ".jsx", ".ts", ".tsx"] as const;

export type UploadValidation = { valid: File[]; rejected: Array<{ name: string; reason: string }> };

/**
 * Upload rules, applied both as the UI pre-check and again inside ApiClient.uploadFiles().
 * Server-side, the Supabase `documents` bucket enforces the 20 MB size cap
 * (supabase/migrations/20261125_audit_remediation.sql).
 */
export function validateUploads(files: File[]): UploadValidation {
  const valid: File[] = [];
  const rejected: UploadValidation["rejected"] = [];

  for (const file of files) {
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
    if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
      rejected.push({ name: file.name, reason: "unsupported file type" });
    } else if (file.size === 0) {
      rejected.push({ name: file.name, reason: "file is empty" });
    } else if (file.size > MAX_UPLOAD_BYTES) {
      rejected.push({ name: file.name, reason: "larger than 20 MB" });
    } else {
      valid.push(file);
    }
  }
  return { valid, rejected };
}
