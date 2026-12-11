"""Bounded public HTTPS retrieval with IP pinning and explicit source hosts."""

import http.client
import ipaddress
import re
import socket
import ssl
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from html.parser import HTMLParser
from urllib.parse import urldefrag, urljoin, urlsplit

from study_abroad.infrastructure.tracing import traced


class PublicWebError(RuntimeError):
    """A safe error without response bodies, query strings or credentials."""

    def __init__(self, message: str, *, code: str = "source_unavailable") -> None:
        super().__init__(message)
        self.code = code


def is_access_denial_notice(text: str) -> bool:
    """Some official handbooks return an incident notice with HTTP 200."""
    return (
        re.fullmatch(
            r"\s*Request\s+unsuccessful\.\s+Incapsula\s+incident\s+ID:\s*[\w-]+\s*",
            text,
            re.IGNORECASE,
        )
        is not None
    )


def public_url(url: str, allowed_hosts: frozenset[str]) -> tuple[str, str]:
    """Validate before DNS, including every redirect and discovered link."""
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").encode("idna").decode("ascii").lower()
        if (
            parsed.scheme != "https"
            or not host
            or parsed.username is not None
            or parsed.password is not None
            or parsed.port not in (None, 443)
            or host not in allowed_hosts
            or len(url) > 4096
            or any(ord(char) < 33 for char in url)
        ):
            raise ValueError
    except (ValueError, UnicodeError):
        raise PublicWebError(
            "Source URL is outside the configured public HTTPS hosts.", code="source_url_blocked"
        ) from None
    return host, urldefrag(url)[0]


def _public_address(host: str) -> str:
    try:
        addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        ips = [ipaddress.ip_address(item[4][0]) for item in addresses]
    except (OSError, ValueError):
        raise PublicWebError(
            "Source hostname could not be resolved.", code="source_network_error"
        ) from None
    if not ips or any(not ip.is_global for ip in ips):
        raise PublicWebError(
            "Source hostname resolves to a non-public address.", code="source_url_blocked"
        )
    return str(ips[0])


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    _context: ssl.SSLContext
    timeout: float

    def __init__(self, host: str, address: str, timeout: float) -> None:
        super().__init__(host, timeout=timeout, context=ssl.create_default_context())
        self.address = address

    def connect(self) -> None:
        # Connect to the validated IP, retaining hostname certificate verification
        # and SNI. A second DNS lookup must not bypass the public-address check.
        connection = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(connection, server_hostname=self.host)
        except BaseException:
            connection.close()
            raise


@dataclass(frozen=True)
class PublicPage:
    url: str
    text: str
    checked_at: datetime
    links: tuple[tuple[str, str], ...]
    truncated: bool = False


class _HTMLText(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.links: list[tuple[str, str]] = []
        self.hidden = 0
        self.anchor: str | None = None
        self.label: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "noscript", "template"}:
            self.hidden += 1
        if tag == "a" and not self.hidden:
            self.anchor = dict(attrs).get("href")
            self.label = []

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "noscript", "template"} and self.hidden:
            self.hidden -= 1
        if tag == "a" and self.anchor is not None:
            if len(self.links) < 500:
                self.links.append((self.anchor, " ".join(self.label)))
            self.anchor = None

    def handle_data(self, data: str) -> None:
        if not self.hidden and data.strip():
            self.parts.append(data.strip())
            if self.anchor is not None:
                self.label.append(data.strip())


class PublicWebFetcher:
    """No cookies, credentials, proxy environment, browser scripts or local URLs.

    The deadline covers network work after DNS and stops before connecting if
    resolution consumed the budget. The system's blocking DNS resolver itself
    cannot be cancelled here and can exceed that wall-clock deadline.
    """

    def __init__(
        self,
        *,
        allowed_hosts: frozenset[str],
        timeout: float = 15,
        max_bytes: int = 2_000_000,
        max_text: int = 24_000,
        max_redirects: int = 3,
    ) -> None:
        if not allowed_hosts or not 0 < timeout <= 30:
            raise ValueError("Public fetching needs explicit hosts and a bounded timeout.")
        if not 0 < max_bytes <= 2_000_000 or not 0 < max_text <= 60_000:
            raise ValueError("Invalid public-source content limit.")
        if not 0 <= max_redirects <= 5:
            raise ValueError("Invalid redirect limit.")
        self.allowed_hosts = frozenset(host.lower() for host in allowed_hosts)
        self.timeout = timeout
        self.max_bytes = max_bytes
        self.max_text = max_text
        self.max_redirects = max_redirects

    def _request(self, url: str, remaining: float) -> tuple[int, dict[str, str], bytes]:
        deadline = time.monotonic() + remaining
        host, url = public_url(url, self.allowed_hosts)
        address = _public_address(host)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise PublicWebError("Source request timed out.", code="source_timeout")
        connection = _PinnedHTTPSConnection(host, address, remaining)
        path = urlsplit(url)
        target = (path.path or "/") + (f"?{path.query}" if path.query else "")
        try:
            connection.request(
                "GET",
                target,
                headers={"Accept-Encoding": "identity", "User-Agent": "StudyAbroad/0.1"},
            )
            left = deadline - time.monotonic()
            if left <= 0:
                raise PublicWebError("Source request timed out.", code="source_timeout")
            if connection.sock is not None:
                connection.sock.settimeout(left)
            response = connection.getresponse()
            headers = {name.lower(): value for name, value in response.getheaders()}
            chunks: list[bytes] = []
            size = 0
            while size <= self.max_bytes:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise PublicWebError("Source request timed out.", code="source_timeout")
                if connection.sock is not None:
                    connection.sock.settimeout(left)
                chunk = response.read1(min(65536, self.max_bytes + 1 - size))
                if not chunk:
                    break
                chunks.append(chunk)
                size += len(chunk)
            if size > self.max_bytes:
                raise PublicWebError("Source response exceeds the content limit.")
            return response.status, headers, b"".join(chunks)
        except TimeoutError:
            raise PublicWebError("Source request timed out.", code="source_timeout") from None
        except (OSError, http.client.HTTPException):
            raise PublicWebError(
                "Public source request failed.", code="source_network_error"
            ) from None
        finally:
            connection.close()

    @traced("source.fetch", "retriever")
    def fetch(self, url: str) -> PublicPage:
        deadline = time.monotonic() + self.timeout
        for _ in range(self.max_redirects + 1):
            _, url = public_url(url, self.allowed_hosts)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise PublicWebError("Source request timed out.", code="source_timeout")
            status, headers, body = self._request(url, remaining)
            if status in {301, 302, 303, 307, 308}:
                location = headers.get("location")
                if not location:
                    raise PublicWebError("Source returned a redirect without a destination.")
                try:
                    url = urljoin(url, location)
                except ValueError:
                    raise PublicWebError(
                        "Source returned an invalid redirect destination."
                    ) from None
                continue
            if status != 200:
                code = (
                    "source_network_error"
                    if 500 <= status <= 599
                    else "source_access_denied"
                    if status in {401, 403, 429}
                    else "source_unavailable"
                )
                raise PublicWebError("Public source returned an unsuccessful response.", code=code)
            if headers.get("content-encoding", "identity").lower() != "identity":
                raise PublicWebError("Compressed source responses are not supported.")
            content_type = headers.get("content-type", "").lower()
            media_type = content_type.split(";", 1)[0].strip()
            if media_type not in {"text/html", "application/xhtml+xml", "text/plain"}:
                raise PublicWebError("Source is not supported HTML or plain text.")
            decoded = body.decode("utf-8", errors="replace")
            parser = _HTMLText()
            if media_type == "text/plain":
                text = decoded.strip()
                links: tuple[tuple[str, str], ...] = ()
            else:
                parser.feed(decoded)
                text = "\n".join(parser.parts)
                resolved_links = []
                for href, label in parser.links:
                    try:
                        resolved_links.append((urljoin(url, href), label))
                    except ValueError:
                        # A malformed optional link must not discard readable
                        # source evidence or prevent collecting valid links.
                        continue
                links = tuple(resolved_links)
            if not text:
                raise PublicWebError("Source contains no readable text.")
            if is_access_denial_notice(text):
                raise PublicWebError(
                    "Access to the public source was denied.", code="source_access_denied"
                )
            return PublicPage(
                url=url,
                text=text[: self.max_text],
                checked_at=datetime.now(UTC),
                links=links,
                truncated=len(text) > self.max_text,
            )
        raise PublicWebError("Source exceeded the redirect limit.")
