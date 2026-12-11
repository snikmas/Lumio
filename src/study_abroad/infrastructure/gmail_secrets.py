"""Linux Secret Service only. Never unlock, enumerate unrelated secrets, or fall back to files."""

import json
from collections.abc import Iterable
from typing import Protocol

from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.gmail_provider import GmailError


class SecretConnection(Protocol):
    def close(self) -> None: ...


class SecretItem(Protocol):
    def is_locked(self) -> bool: ...
    def get_secret(self) -> bytes: ...
    def delete(self) -> None: ...


class SecretCollection(Protocol):
    def is_locked(self) -> bool: ...
    def search_items(self, attributes: dict[str, str]) -> Iterable[SecretItem]: ...
    def create_item(
        self,
        label: str,
        attributes: dict[str, str],
        secret: bytes,
        *,
        replace: bool,
        content_type: str,
    ) -> SecretItem: ...


class LinuxGmailSecrets:
    @staticmethod
    def _collection() -> tuple[SecretConnection, SecretCollection]:
        connection = None
        try:
            import secretstorage

            connection = secretstorage.dbus_init()
            collection = secretstorage.get_default_collection(connection)
            if collection.is_locked():
                raise GmailError("gmail_secure_store_locked")
            return connection, collection
        except Exception:
            if connection is not None:
                connection.close()
            raise GmailError("gmail_secure_store_unavailable") from None

    def _items(self, collection: SecretCollection, key: str) -> list[SecretItem]:
        return list(collection.search_items({"application": "lumio-gmail-pilot", "binding": key}))

    def get(self, key: str) -> JsonObject:
        connection, collection = self._collection()
        try:
            items = self._items(collection, key)
            if len(items) != 1 or items[0].is_locked():
                raise GmailError("gmail_reconnect_required")
            return json_object(json.loads(items[0].get_secret()))
        except Exception:
            raise GmailError("gmail_secure_store_unavailable") from None
        finally:
            connection.close()

    def put(self, key: str, value: JsonObject) -> None:
        connection, collection = self._collection()
        try:
            collection.create_item(
                "Lumio Gmail grant",
                {
                    "application": "lumio-gmail-pilot",
                    "binding": key,
                },
                json.dumps(value).encode(),
                replace=True,
                content_type="application/json",
            )
        except Exception:
            raise GmailError("gmail_secure_store_unavailable") from None
        finally:
            connection.close()

    def delete(self, key: str) -> None:
        connection, collection = self._collection()
        try:
            for item in self._items(collection, key):
                if item.is_locked():
                    raise GmailError("gmail_secure_store_locked")
                item.delete()
        except Exception:
            raise GmailError("gmail_secure_store_unavailable") from None
        finally:
            connection.close()

    def available(self) -> None:
        connection, _ = self._collection()
        connection.close()
