//! The directory that holds the account's keys. Anyone who can read it can use the account.

use std::fs::{self, File, Permissions};
use std::io::{Error, ErrorKind, Result};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

const DATABASE: &str = "session.db";

pub struct StateDir {
    path: PathBuf,
    /// Held for as long as the program runs. Two programs on one account would throw each other
    /// out of WhatsApp.
    _lock: File,
}

impl StateDir {
    /// Call after `private_files`, so that everything SQLite creates is private too.
    pub fn open(path: &Path) -> Result<Self> {
        fs::create_dir_all(path)?;
        fs::set_permissions(path, Permissions::from_mode(0o700))?;
        let lock = File::create(path.join("lock"))?;
        lock.try_lock()
            .map_err(|_| Error::new(ErrorKind::ResourceBusy, "another program is using it"))?;
        let state = Self {
            path: path.to_path_buf(),
            _lock: lock,
        };
        for file in state.files() {
            if file.exists() {
                fs::set_permissions(&file, Permissions::from_mode(0o600))?;
            }
        }
        Ok(state)
    }

    pub fn database(&self) -> PathBuf {
        self.path.join(DATABASE)
    }

    pub fn has_session(&self) -> bool {
        self.database().exists()
    }

    pub fn clear(&self) -> Result<()> {
        for file in self.files() {
            match fs::remove_file(&file) {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        Ok(())
    }

    /// The database and the files SQLite keeps next to it.
    fn files(&self) -> [PathBuf; 4] {
        ["", "-wal", "-shm", "-journal"].map(|suffix| self.path.join(format!("{DATABASE}{suffix}")))
    }
}

/// Makes every file this program creates readable by its own user only.
pub fn private_files() {
    rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o077));
}

#[cfg(test)]
mod tests {
    use super::*;
    use whatsapp_rust::bot::Bot;
    use whatsapp_rust::prelude::SqliteStore;

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[tokio::test]
    async fn only_the_user_can_read_the_keys() {
        private_files();
        let root = std::env::temp_dir().join(format!("paseo-call-state-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::set_permissions(&root, Permissions::from_mode(0o755)).unwrap();
        let state = StateDir::open(&root).unwrap();
        assert_eq!(mode(&root), 0o700);
        assert!(!state.has_session());

        // What linking does: open the database and write a new device's keys to it.
        let store = SqliteStore::open(state.database().to_str().unwrap())
            .await
            .unwrap();
        let bot = Bot::builder().with_backend(store).build().await.unwrap();
        let mut found = Vec::new();
        for file in state.files().iter().filter(|file| file.exists()) {
            assert_eq!(mode(file), 0o600, "{}", file.display());
            found.push(file.file_name().unwrap().to_str().unwrap().to_owned());
        }
        assert_eq!(found, ["session.db", "session.db-wal", "session.db-shm"]);

        assert!(StateDir::open(&root).is_err(), "a second program got in");
        drop(bot);
        state.clear().unwrap();
        assert!(!state.has_session());
        fs::remove_dir_all(&root).unwrap();
    }
}
