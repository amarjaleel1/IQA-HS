/**
 * Client-side validation for a registration form: required fields, e-mail format and
 * password strength. Returns a map of field -> error message.
 */
export function validateRegistration({ name, email, password }) {
  const errors = {};
  if (!name || !name.trim()) errors.name = "Name is required";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || "")) errors.email = "Enter a valid e-mail address";
  if (!password || password.length < 12) errors.password = "Use at least 12 characters";
  else if (!/[0-9]/.test(password) || !/[A-Za-z]/.test(password)) errors.password = "Mix letters and digits";
  return errors;
}
