import java.util.Optional;

/** Data access for user records stored in the users table. */
public interface UserRepository {
    Optional<User> findByUsername(String username);
    Optional<User> findById(long id);
    void save(User user);

    record User(long id, String username, String passwordHash, String email) {}
}
