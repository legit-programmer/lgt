"""Where a workspace keeps the one secret a person types into Lgt."""

from __future__ import annotations

import logging
import os
import secrets
from pathlib import Path

import keyring
from keyring.errors import KeyringError, PasswordDeleteError

from .daemon import _private_file


log = logging.getLogger(__name__)
SERVICE = "Lgt"


class KeyStorageError(RuntimeError):
    """The secret could not be saved or read; the message never contains it."""


class KeyVault:
    """The system's credential store, or an owner-only file where none is available.

    Neither is a wall against the agents: they run as the same OS user with full
    permissions. It keeps the key out of the database, logs, prompts and API.
    """

    def __init__(self, name: str, fallback: Path, *, use_keychain: bool = True) -> None:
        self.name = name
        self.fallback = fallback
        self.use_keychain = use_keychain and self._keychain_works()

    @staticmethod
    def _keychain_works() -> bool:
        try:
            # The null and fail backends report a priority of zero or less.
            return keyring.get_keyring().priority > 0
        except Exception:
            return False

    @property
    def storage(self) -> str:
        return "keychain" if self.use_keychain else "file"

    def get(self) -> str | None:
        if self.use_keychain:
            try:
                return keyring.get_password(SERVICE, self.name) or None
            except KeyringError as error:
                raise KeyStorageError("The system's credential store didn't open.") from error
        try:
            return self.fallback.read_text(encoding="utf-8").strip() or None
        except FileNotFoundError:
            return None
        except OSError as error:
            raise KeyStorageError("The saved key could not be read.") from error

    def set(self, value: str) -> None:
        if self.use_keychain:
            try:
                keyring.set_password(SERVICE, self.name, value)
            except KeyringError as error:
                raise KeyStorageError("The system's credential store didn't save the key.") from error
            return
        temporary = self.fallback.with_name(f".{self.fallback.name}-{secrets.token_hex(8)}.tmp")
        try:
            self.fallback.parent.mkdir(parents=True, exist_ok=True)
            # Restrict the file before the key goes in; O_EXCL never follows a planted link.
            descriptor = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                _private_file(temporary)
                stream.write(value)
            os.replace(temporary, self.fallback)
        except OSError as error:
            raise KeyStorageError("The key could not be saved.") from error
        finally:
            temporary.unlink(missing_ok=True)

    def delete(self) -> None:
        if self.use_keychain:
            try:
                keyring.delete_password(SERVICE, self.name)
            except PasswordDeleteError:
                pass  # Nothing was saved under this name.
            except KeyringError as error:
                raise KeyStorageError("The system's credential store didn't remove the key.") from error
            return
        try:
            self.fallback.unlink(missing_ok=True)
        except OSError as error:
            raise KeyStorageError("The key could not be removed.") from error
