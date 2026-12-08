"""Linux Secret Service only. Never unlock, enumerate unrelated secrets, or fall back to files."""

import json

from study_abroad.infrastructure.gmail_provider import GmailError


class LinuxGmailSecrets:
    @staticmethod
    def _collection():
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

    def _items(self, collection, key):
        return list(collection.search_items({"application": "lumio-gmail-pilot", "binding": key}))

    def get(self, key):
        connection, collection = self._collection()
        try:
            items = self._items(collection, key)
            if len(items) != 1 or items[0].is_locked():
                raise GmailError("gmail_reconnect_required")
            return json.loads(items[0].get_secret())
        except Exception:
            raise GmailError("gmail_secure_store_unavailable") from None
        finally:
            connection.close()

    def put(self, key, value):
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

    def delete(self, key):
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

    def available(self):
        connection, _ = self._collection()
        connection.close()
