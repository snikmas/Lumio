"""Bounded Google REST transport. No inbox enumeration, redirects or mutation except send/revoke."""

import base64
import json
import time
from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import TypedDict, Unpack
from urllib.parse import urlencode

import httpx
from pydantic import TypeAdapter

from study_abroad.domain.json_data import JsonObject, json_object


class RequestOptions(TypedDict, total=False):
    data: dict[str, str]
    params: dict[str, str | int]
    json: JsonObject


type Dispatch = Callable[[], AbstractContextManager[object]]

SCOPES = frozenset(
    {
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/gmail.send",
    }
)
CALLBACK_PATH = "/api/gmail/oauth/callback"


class GmailError(ValueError):
    def __init__(self, code: str = "gmail_unavailable") -> None:
        self.code = code
        super().__init__(
            "Gmail action stopped. Check the saved state; reconnect if access expired."
        )


class GoogleGmail:
    def __init__(
        self,
        client_id: str,
        client_secret: str = "",
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.client_id = client_id
        self.client_secret = client_secret
        self.transport = transport

    def _request(
        self,
        method: str,
        url: str,
        *,
        dispatch: Dispatch,
        token: str | None = None,
        **kwargs: Unpack[RequestOptions],
    ) -> JsonObject:
        # Each HTTP step is admitted separately, including reconciliation's raw read.
        with dispatch():
            return self._transport_request(method, url, token=token, **kwargs)

    def _transport_request(
        self,
        method: str,
        url: str,
        *,
        token: str | None = None,
        **kwargs: Unpack[RequestOptions],
    ) -> JsonObject:
        # trust_env=False prevents ambient proxies/netrc from receiving mail or authorization.
        try:
            deadline = time.monotonic() + 20
            with httpx.Client(
                transport=self.transport
                if self.transport is not None
                else httpx.HTTPTransport(retries=0, trust_env=False),
                trust_env=False,
                timeout=5,
                follow_redirects=False,
            ) as client:
                headers = {"Authorization": f"Bearer {token}"} if token else {}
                with client.stream(method, url, headers=headers, **kwargs) as response:
                    if response.status_code in {401, 403}:
                        raise GmailError("gmail_reconnect_required")
                    if response.status_code == 404:
                        raise GmailError("gmail_not_found")
                    if response.status_code != 200:
                        raise GmailError()
                    content = bytearray()
                    for block in response.iter_bytes():
                        if time.monotonic() > deadline:
                            raise GmailError("gmail_unavailable")
                        if len(content) + len(block) > 8 * 1024 * 1024:
                            raise GmailError("gmail_response_limit")
                        content.extend(block)
                    result = json.loads(content) if content else {}
                    if not isinstance(result, dict):
                        raise GmailError()
                    return json_object(result)
        except (httpx.HTTPError, ValueError) as error:
            if isinstance(error, GmailError):
                raise
            raise GmailError() from None

    def authorization_url(self, redirect: str, state: str, challenge: str) -> str:
        return "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode(
            {
                "client_id": self.client_id,
                "redirect_uri": redirect,
                "response_type": "code",
                "scope": " ".join(sorted(SCOPES)),
                "state": state,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "access_type": "offline",
                "prompt": "consent",
                "include_granted_scopes": "false",
            }
        )

    def exchange(
        self, code: str, verifier: str, redirect: str, *, dispatch: Dispatch
    ) -> JsonObject:
        return self._request(
            "POST",
            "https://oauth2.googleapis.com/token",
            dispatch=dispatch,
            data={
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "code": code,
                "code_verifier": verifier,
                "redirect_uri": redirect,
                "grant_type": "authorization_code",
            },
        )

    def refresh(self, refresh: str, *, dispatch: Dispatch) -> JsonObject:
        return self._request(
            "POST",
            "https://oauth2.googleapis.com/token",
            dispatch=dispatch,
            data={
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "refresh_token": refresh,
                "grant_type": "refresh_token",
            },
        )

    def revoke(self, refresh: str, *, dispatch: Dispatch) -> None:
        self._request(
            "POST",
            "https://oauth2.googleapis.com/revoke",
            dispatch=dispatch,
            data={"token": refresh},
        )

    def profile(self, token: str, *, dispatch: Dispatch) -> str:
        result = self._request(
            "GET",
            "https://gmail.googleapis.com/gmail/v1/users/me/profile",
            dispatch=dispatch,
            token=token,
        )["emailAddress"]
        return TypeAdapter(str).validate_python(result)

    def send(self, token: str, raw: bytes, *, dispatch: Dispatch) -> JsonObject:
        return self._request(
            "POST",
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
            dispatch=dispatch,
            token=token,
            json={"raw": base64.urlsafe_b64encode(raw).decode()},
        )

    def thread(self, token: str, thread_id: str, *, dispatch: Dispatch) -> JsonObject:
        return self._request(
            "GET",
            f"https://gmail.googleapis.com/gmail/v1/users/me/threads/{thread_id}",
            dispatch=dispatch,
            token=token,
            params={"format": "full"},
        )

    def sent_candidates(
        self, token: str, message_id: str, *, dispatch: Dispatch
    ) -> list[JsonObject]:
        result = self._request(
            "GET",
            "https://gmail.googleapis.com/gmail/v1/users/me/messages",
            dispatch=dispatch,
            token=token,
            params={"q": f"in:sent rfc822msgid:{message_id}", "maxResults": 2},
        )
        messages = TypeAdapter(list[dict[str, str]]).validate_python(result.get("messages", []))
        if result.get("nextPageToken") or len(messages) != 1:
            return []
        return [
            self._request(
                "GET",
                f"https://gmail.googleapis.com/gmail/v1/users/me/messages/{messages[0]['id']}",
                dispatch=dispatch,
                token=token,
                params={"format": "raw"},
            )
        ]
