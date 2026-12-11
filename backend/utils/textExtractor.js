const fs = require("fs");
const path = require("path");

/**
 * Extracts text from an uploaded PDF or PPTX document.
 * @returns {Promise<{success: boolean, text: string, error: string|null}>}
 */
async function extractText(buffer, originalName) {
  const ext = path.extname(originalName || "").toLowerCase();

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      success: false,
      text: "",
      error: "Uploaded document is empty or invalid.",
    };
  }

  if (ext === ".pdf") {
    let parser = null;

    try {
      const { PDFParse } = require("pdf-parse");

      parser = new PDFParse({ data: buffer });
      const result = await parser.getText();
      const text = typeof result?.text === "string" ? result.text : "";

      if (!text.trim()) {
        return {
          success: false,
          text: "",
          error: "PDF contains no extractable text.",
        };
      }

      return { success: true, text, error: null };
    } catch (err) {
      console.error("Error parsing PDF text contents:", err);

      return {
        success: false,
        text: "",
        error: `PDF text extraction failed: ${err.message}`,
      };
    } finally {
      if (parser) {
        await parser.destroy().catch((err) => {
          console.error("Could not clean up PDF parser:", err);
        });
      }
    }
  }

  if (ext === ".pptx") {
    let tempFilePath = null;

    try {
      const officeParser = require("officeparser");
      const tempDir = path.join(__dirname, "..", "temp");

      await fs.promises.mkdir(tempDir, { recursive: true });

      tempFilePath = path.join(
        tempDir,
        `temp-${Date.now()}-${Math.round(Math.random() * 1e9)}.pptx`
      );

      await fs.promises.writeFile(tempFilePath, buffer);

      const extracted = await officeParser.parseOffice(tempFilePath);
      const text =
        typeof extracted === "string"
          ? extracted
          : typeof extracted?.toText === "function"
            ? extracted.toText()
            : "";

      if (!text.trim()) {
        return {
          success: false,
          text: "",
          error: "PPTX contains no extractable text.",
        };
      }

      return { success: true, text, error: null };
    } catch (err) {
      console.error("Error parsing PPTX text contents:", err);
      return {
        success: false,
        text: "",
        error: `PPTX text extraction failed: ${err.message}`,
      };
    } finally {
      if (tempFilePath) {
        try {
          await fs.promises.unlink(tempFilePath);
        } catch (err) {
          if (err.code !== "ENOENT") {
            console.error("Could not clean up temporary PPTX file:", err);
          }
        }
      }
    }
  }

  return {
    success: false,
    text: "",
    error: `Unsupported file format for text extraction: ${ext || "unknown"}`,
  };
}

module.exports = { extractText };
