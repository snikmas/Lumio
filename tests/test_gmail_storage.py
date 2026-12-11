"""Synthetic mail-record storage contracts, without provider or secret-store access."""

from pathlib import Path

import pytest

from study_abroad.application.gmail_storage import MailTx
from study_abroad.application.runtime import open_workflow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


@pytest.fixture
def records(tmp_path):
    with open_workflow(tmp_path / "workspace", FIXTURES) as workflow:
        yield workflow.records


def test_mail_records_distinguish_missing_json_null_and_current_upsert(records):
    with records.transaction() as transaction:
        mail = MailTx(transaction)
        assert mail.get("missing", "default") == "default"
        mail.put("nullable", None)
        assert mail.get("nullable", "default") is None
        mail.put("draft", {"revision": 1, "body": "Synthetic first draft"})
        assert mail.get("draft") == {"revision": 1, "body": "Synthetic first draft"}
        mail.put("draft", {"revision": 2, "body": "Synthetic revised draft"})
        assert mail.get("draft") == {"revision": 2, "body": "Synthetic revised draft"}
    with records.transaction(write=False) as transaction:
        mail = MailTx(transaction)
        assert mail.get("nullable", "default") is None
        assert mail.get("draft") == {"revision": 2, "body": "Synthetic revised draft"}


def test_mail_records_filter_in_key_order_and_rollback_atomically(records):
    with records.transaction() as transaction:
        mail = MailTx(transaction)
        mail.put("draft:b", {"revision": 2})
        mail.put("other:a", {"revision": 9})
        mail.put("draft:a", {"revision": 1})
    with pytest.raises(RuntimeError, match="abort synthetic transaction"):
        with records.transaction() as transaction:
            mail = MailTx(transaction)
            mail.put("draft:a", {"revision": 3})
            mail.put("draft:c", {"revision": 4})
            raise RuntimeError("abort synthetic transaction")
    with records.transaction(write=False) as transaction:
        mail = MailTx(transaction)
        assert mail.items("draft:") == [
            ("draft:a", {"revision": 1}),
            ("draft:b", {"revision": 2}),
        ]
        assert mail.get("draft:c", "missing") == "missing"
