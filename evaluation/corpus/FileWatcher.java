import java.nio.file.*;

/** Watches a directory and reports created, modified and deleted files. */
public class FileWatcher {
    public static void watch(Path directory) throws Exception {
        try (WatchService service = FileSystems.getDefault().newWatchService()) {
            directory.register(service,
                StandardWatchEventKinds.ENTRY_CREATE,
                StandardWatchEventKinds.ENTRY_MODIFY,
                StandardWatchEventKinds.ENTRY_DELETE);
            while (true) {
                WatchKey key = service.take();
                for (WatchEvent<?> event : key.pollEvents()) {
                    System.out.println(event.kind().name() + ": " + event.context());
                }
                if (!key.reset()) break;
            }
        }
    }
}
