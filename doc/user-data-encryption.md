# User data encryption

Four columns of `users` are encrypted: `iban`, `iban_holder_name`, `phone_number` and `birthday`. Each value is bound to its user's id, so a value copied to another user's row can't be decrypted. The code is `backend/lib/encryption.rb`.

## Which key

Each value starts with a version that says which secret it needs:

| Version | Secret          | Written when               |
| ------- | --------------- | -------------------------- |
| 2       | `APP_SECRET`    | `USER_DATA_KEY` is not set |
| 3       | `USER_DATA_KEY` | `USER_DATA_KEY` is set     |

`APP_SECRET` also signs sessions and links. Replacing it should only sign people out, but while version 2 values exist it also makes those unreadable, for good. With a key of its own, user data no longer depends on it.

`USER_DATA_KEY` is optional, so the code can be deployed before the key exists. Once version 3 values exist, losing the key loses them: keep a copy outside the server.

## Moving to USER_DATA_KEY

1. Make a database backup, and deploy a release that knows about `USER_DATA_KEY`. Older releases can't read version 3, so don't roll back past it after step 2.
2. Generate a key with `ruby -e "require 'securerandom'; puts SecureRandom.base64(32)"`, set it for the web and admin processes, and restart both. From here on, saved profiles use it.
3. Run `bundle exec rake db:reencrypt_user_data` in the production environment. It moves one user at a time while the app runs, and is safe to run again.
4. Check that it ends with `Values that still need APP_SECRET: 0`. `bundle exec rake db:encryption_report` prints the same report without changing anything.

Only then is it safe to replace `APP_SECRET`. A backup from before step 3 still needs the old one, so keep that for as long as you keep those backups.

Re-encrypting updates the user's row, so clients fetch the members concerned once more.
