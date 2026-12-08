"""Bounded Google REST transport. No inbox enumeration, redirects or mutation except send/revoke."""

import base64
import json
import time
from urllib.parse import urlencode

import httpx

SCOPES = frozenset(
    {
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/gmail.send",
    }
)
CALLBACK_PATH = "/api/gmail/oauth/callback"


class GmailError(ValueError):
    def __init__(self, code="gmail_unavailable"):
        self.code = code
        super().__init__(
            "Gmail action stopped. Check the saved state; reconnect if access expired."
        )


class GoogleGmail:
    def __init__(self, client_id, client_secret="", *, transport=None):
        self.client_id = client_id
        self.client_secret = client_secret
        self.transport = transport

    def _request(self, method, url, *, dispatch, **kwargs):
        # Each HTTP step is admitted separately, including reconciliation's raw read.
        with dispatch():
            return self._transport_request(method, url, **kwargs)

    def _transport_request(self, method, url, *, token=None, **kwargs):
        # trust_env=False prevents ambient proxies/netrc from receiving mail or authorization.
        try:
            deadline = time.monotonic() + 20
            with httpx.Client(
                transport=self.transport, trust_env=False, timeout=5, follow_redirects=False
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
                    return result
        except (httpx.HTTPError, ValueError) as error:
            if isinstance(error, GmailError):
                raise
            raise GmailError() from None

    def authorization_url(self, redirect, state, challenge):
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

    def exchange(self, code, verifier, redirect, *, dispatch):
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

    def refresh(self, refresh, *, dispatch):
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

    def revoke(self, refresh, *, dispatch):
        self._request(
            "POST",
            "https://oauth2.googleapis.com/revoke",
            dispatch=dispatch,
            data={"token": refresh},
        )

    def profile(self, token, *, dispatch):
        return self._request(
            "GET",
            "https://gmail.googleapis.com/gmail/v1/users/me/profile",
            dispatch=dispatch,
            token=token,
        )["emailAddress"]

    def send(self, token, raw, *, dispatch):
        return self._request(
            "POST",
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
            dispatch=dispatch,
            token=token,
            json={"raw": base64.urlsafe_b64encode(raw).decode()},
        )

    def thread(self, token, thread_id, *, dispatch):
        return self._request(
            "GET",
            f"https://gmail.googleapis.com/gmail/v1/users/me/threads/{thread_id}",
            dispatch=dispatch,
            token=token,
            params={"format": "full"},
        )

    def sent_candidates(self, token, message_id, *, dispatch):
        result = self._request(
            "GET",
            "https://gmail.googleapis.com/gmail/v1/users/me/messages",
            dispatch=dispatch,
            token=token,
            params={"q": f"in:sent rfc822msgid:{message_id}", "maxResults": 2},
        )
        messages = result.get("messages", [])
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
