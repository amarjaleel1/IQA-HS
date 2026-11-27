import java.io.IOException;
import java.io.Writer;
import java.util.List;

/** Writes report rows as CSV, quoting fields that contain commas, quotes or newlines. */
public class CsvExporter {
    public static void write(Writer out, List<String> header, List<List<String>> rows) throws IOException {
        out.write(String.join(",", header.stream().map(CsvExporter::quote).toList()) + "\n");
        for (List<String> row : rows) {
            out.write(String.join(",", row.stream().map(CsvExporter::quote).toList()) + "\n");
        }
    }

    static String quote(String field) {
        if (field.contains(",") || field.contains("\"") || field.contains("\n")) {
            return "\"" + field.replace("\"", "\"\"") + "\"";
        }
        return field;
    }
}
