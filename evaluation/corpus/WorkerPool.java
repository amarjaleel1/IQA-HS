import java.util.List;
import java.util.concurrent.*;

/** Runs independent jobs on a fixed thread pool and waits for all results. */
public class WorkerPool {
    public static <T> List<T> runAll(List<Callable<T>> jobs, int threads) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(threads);
        try {
            List<Future<T>> futures = executor.invokeAll(jobs);
            List<T> results = new java.util.ArrayList<>();
            for (Future<T> future : futures) results.add(future.get(30, TimeUnit.SECONDS));
            return results;
        } finally {
            executor.shutdown();
        }
    }
}
