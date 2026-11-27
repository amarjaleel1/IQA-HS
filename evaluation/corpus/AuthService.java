import java.util.Map;
import java.util.Optional;

/**
 * Authenticates users by username and password and issues session tokens.
 * Locks an account after five failed login attempts.
 */
public class AuthService {
    private final UserRepository users;
    private final PasswordHasher hasher;
    private final Map<String, Integer> failedAttempts;

    public AuthService(UserRepository users, PasswordHasher hasher, Map<String, Integer> failedAttempts) {
        this.users = users;
        this.hasher = hasher;
        this.failedAttempts = failedAttempts;
    }

    public Optional<String> login(String username, String password) {
        if (failedAttempts.getOrDefault(username, 0) >= 5) {
            throw new IllegalStateException("account locked");
        }
        return users.findByUsername(username)
            .filter(user -> hasher.matches(password, user.passwordHash()))
            .map(user -> {
                failedAttempts.remove(username);
                return SessionTokens.issue(user.id());
            })
            .or(() -> {
                failedAttempts.merge(username, 1, Integer::sum);
                return Optional.empty();
            });
    }
}
