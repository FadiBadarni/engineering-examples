import static java.nio.charset.StandardCharsets.ISO_8859_1;
import static java.nio.charset.StandardCharsets.UTF_8;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** Controlled experiment on one known PDF. No parser, editor or network client. */
public final class CheckPdfRoles {
    private static final String SHA256 =
        "a91a0fb72669008cb1f4217c363ea49b703c66f7959a0b299633aab3a56d0942";

    public static void main(String[] args) throws Exception {
        require(args.length == 1, "Expected the path to the public CV");
        Path input = Path.of(args[0]);
        require(Files.size(input) == 147_517, "Different PDF. Check the file and version.");
        byte[] cv = Files.readAllBytes(input);
        require(hash(cv).equals(SHA256), "Different PDF. Check the file and version.");

        // This byte sits in the dictionary key. Leave every cross-reference offset intact.
        int key = new String(cv, ISO_8859_1).indexOf("/RoleMap<</Strong/Span>>");
        require(key >= 0, "Expected the direct role map");
        byte[] control = cv.clone();
        control[key + 7] = 'X';

        Report mapped = inspect(cv);
        Report unmapped = inspect(control);
        require(Arrays.equals(mapped.page(), unmapped.page()), "Page image changed");
        require(mapped.links().size() == 8 && mapped.links().equals(unmapped.links()), "Links changed");
        require(mapped.warnings().isEmpty(), "Unexpected diagnostic on the published CV");
        require(unmapped.warnings().size() == 8
                && unmapped.warnings().stream().allMatch(s -> s.contains("Strong")),
                "This Poppler build did not reproduce the eight Strong diagnostics");

        // Compare text in order, including repeated labels. No set subtraction.
        int cursor = 0;
        var missing = new ArrayList<String>();
        for (String run : mapped.runs()) {
            if (cursor < unmapped.runs().size() && unmapped.runs().get(cursor).equals(run)) {
                cursor++;
            } else {
                missing.add(run);
            }
        }
        require(cursor == unmapped.runs().size(), "Unexpected new or reordered text");
        require(missing.size() == 8 && missing.contains("\"13,307 essays\""),
                "Expected eight omitted text runs, including the essay count");
        System.out.println("One byte changed at offset " + (key + 7) + " (zero-based)");
        System.out.println("Identical 180 dpi rendering, PPM SHA-256 " + hash(mapped.page()));
        System.out.println("Identical link list (8). Missing from the control's structure (8)");
        missing.forEach(System.out::println);
    }

    private record Report(byte[] page, List<String> links, List<String> runs, List<String> warnings) {}

    private static Report inspect(byte[] pdf) throws IOException, InterruptedException {
        Path dir = Files.createTempDirectory("pdf-roles-");
        Path in = dir.resolve("input.pdf"), out = dir.resolve("output"), err = dir.resolve("error");
        try {
            Files.write(in, pdf);
            run(in, out, err, "pdftoppm", "-r", "180", "-singlefile", "-");
            byte[] page = Files.readAllBytes(out);
            require(page.length > 2 && page[0] == 'P' && page[1] == '6' && Files.size(err) == 0,
                    "Expected a binary PPM without warnings");
            run(in, out, err, "pdfinfo", "-url", "-");
            List<String> links = Files.readAllLines(out, UTF_8).stream().skip(1).toList();
            require(Files.size(err) == 0, "URL extraction failed");
            run(in, out, err, "pdfinfo", "-struct-text", "-enc", "UTF-8", "-");
            List<String> runs = Files.readAllLines(out, UTF_8).stream()
                    .map(String::strip).filter(s -> s.startsWith("\"")).toList();
            return new Report(page, links, runs, Files.readAllLines(err, UTF_8));
        } finally {
            for (Path file : List.of(in, out, err, dir)) Files.deleteIfExists(file);
        }
    }

    private static void run(Path input, Path output, Path errors, String... command)
            throws IOException, InterruptedException {
        Process process = new ProcessBuilder(command).redirectInput(input.toFile())
                .redirectOutput(output.toFile()).redirectError(errors.toFile()).start();
        try {
            if (!process.waitFor(30, TimeUnit.SECONDS)) throw new IOException(command[0] + " timed out");
            require(process.exitValue() == 0, command[0] + " failed");
        } finally {
            if (process.isAlive()) process.destroyForcibly().waitFor();
        }
    }

    private static String hash(byte[] bytes) throws NoSuchAlgorithmException {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private static void require(boolean condition, String reason) {
        if (!condition) throw new IllegalStateException(reason);
    }
}
