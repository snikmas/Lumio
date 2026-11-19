import socket

import pytest

from study_abroad.infrastructure.sources import public_web as web

HOSTS = frozenset({"university.example"})
URL = "https://university.example/programme"


@pytest.mark.parametrize(
    "url",
    [
        "http://university.example/programme",
        "file:///etc/passwd",
        "https://university.example:444/programme",
        "https://name@university.example/programme",
        "https://:password@university.example/programme",
        "https://@university.example/programme",
        "https://other.example/programme",
        "https://university.example.evil.example/programme",
        "https://127.0.0.1/programme",
        "https://[::1]/programme",
        "https://university.example/programme\n",
        "https://university.example/a b",
        "https://university.example/" + "x" * 4096,
        "https://university.example:invalid/programme",
    ],
)
def test_invalid_urls_are_rejected_before_dns(monkeypatch, url):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: pytest.fail("DNS was called"))
    with pytest.raises(web.PublicWebError):
        web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(url)


def addresses(*ips):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ips]


@pytest.mark.parametrize(
    "ips",
    [
        ("127.0.0.1",),
        ("10.0.0.1",),
        ("169.254.169.254",),
        ("192.168.1.1",),
        ("::1",),
        ("fc00::1",),
        ("8.8.8.8", "10.0.0.1"),
        (),
    ],
)
def test_private_or_mixed_dns_is_rejected(monkeypatch, ips):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: addresses(*ips))
    with pytest.raises(web.PublicWebError, match="non-public"):
        web._public_address("university.example")


def test_public_dns_address_is_selected_and_resolution_failure_is_safe(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: addresses("8.8.8.8"))
    assert web._public_address("university.example") == "8.8.8.8"

    def unavailable(*args, **kwargs):
        raise OSError("sensitive-system-error")

    monkeypatch.setattr(socket, "getaddrinfo", unavailable)
    with pytest.raises(web.PublicWebError) as error:
        web._public_address("university.example")
    assert "sensitive-system-error" not in str(error.value)


def fake_requests(monkeypatch, responses):
    calls = []

    def request(self, url, remaining):
        calls.append((url, remaining))
        return responses.pop(0)

    monkeypatch.setattr(web.PublicWebFetcher, "_request", request)
    return calls


def test_redirect_target_revalidated_before_request(monkeypatch):
    calls = fake_requests(monkeypatch, [(302, {"location": "https://127.0.0.1/private"}, b"")])
    with pytest.raises(web.PublicWebError, match="outside"):
        web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL)
    assert len(calls) == 1


def test_relative_redirect_and_html_parsing_strip_hidden_content(monkeypatch):
    html = (
        b"<html><style>secret-style</style><script>secret-script</script>"
        b"<template>secret-template</template><noscript>secret-noscript</noscript>"
        b"<h1>Master programme</h1><a href='../requirements'>Entry requirements</a></html>"
    )
    calls = fake_requests(
        monkeypatch,
        [
            (302, {"location": "/courses/msc#details"}, b""),
            (200, {"content-type": "text/html; charset=utf-8"}, html),
        ],
    )
    page = web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL)
    assert page.url == "https://university.example/courses/msc"
    assert page.text == "Master programme\nEntry requirements"
    assert page.links == (("https://university.example/requirements", "Entry requirements"),)
    assert page.checked_at.tzinfo is not None
    assert len(calls) == 2


def test_malformed_optional_link_preserves_source_and_valid_links(monkeypatch):
    fake_requests(
        monkeypatch,
        [
            (
                200,
                {"content-type": "text/html"},
                (
                    b'<h1>Master programme</h1><a href="https://[">Entry</a>'
                    b'<a href="/requirements">Requirements</a>'
                ),
            )
        ],
    )
    page = web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL)
    assert "Master programme" in page.text
    assert page.links == (("https://university.example/requirements", "Requirements"),)


def test_malformed_redirect_returns_sanitized_source_error(monkeypatch):
    calls = fake_requests(monkeypatch, [(302, {"location": "https://[private-body"}, b"")])
    with pytest.raises(web.PublicWebError, match="invalid redirect") as error:
        web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL)
    assert "private-body" not in str(error.value)
    assert len(calls) == 1


@pytest.mark.parametrize(
    "response",
    [
        (302, {}, b""),
        (403, {"content-type": "text/html"}, b"private-body"),
        (200, {"content-type": "application/pdf"}, b"private-body"),
        (200, {"content-type": "text/html", "content-encoding": "gzip"}, b"private-body"),
        (200, {"content-type": "text/html"}, b"<script>private-body</script>"),
    ],
)
def test_unsupported_response_is_sanitized(monkeypatch, response):
    fake_requests(monkeypatch, [response])
    with pytest.raises(web.PublicWebError) as error:
        web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL)
    assert "private-body" not in str(error.value)


def test_redirect_and_text_limits_are_explicit(monkeypatch):
    fake_requests(monkeypatch, [(302, {"location": "/next"}, b"")] * 2)
    with pytest.raises(web.PublicWebError, match="redirect limit"):
        web.PublicWebFetcher(allowed_hosts=HOSTS, max_redirects=1).fetch(URL)
    fake_requests(monkeypatch, [(200, {"content-type": "text/plain"}, b"abcdefghij")])
    page = web.PublicWebFetcher(allowed_hosts=HOSTS, max_text=4).fetch(URL)
    assert page.text == "abcd"
    assert page.truncated is True


class Response:
    status = 200

    def __init__(self, body):
        self.body = body

    def getheaders(self):
        return [("Content-Type", "text/plain")]

    def read1(self, count):
        result, self.body = self.body[:count], self.body[count:]
        return result


class Connection:
    def __init__(self, body):
        self.body = body
        self.sock = self
        self.timeouts = []
        self.closed = False

    def settimeout(self, timeout):
        self.timeouts.append(timeout)

    def request(self, *args, **kwargs):
        self.request_headers = kwargs["headers"]

    def getresponse(self):
        return Response(self.body)

    def close(self):
        self.closed = True


def test_request_pins_validated_ip_bounds_bytes_and_closes(monkeypatch):
    monkeypatch.setattr(web, "_public_address", lambda host: "8.8.8.8")
    connection = Connection(b"123456")
    parameters = []

    def connect(host, address, remaining):
        parameters.append((host, address, remaining))
        return connection

    monkeypatch.setattr(web, "_PinnedHTTPSConnection", connect)
    fetcher = web.PublicWebFetcher(allowed_hosts=HOSTS, max_bytes=5)
    with pytest.raises(web.PublicWebError, match="content limit"):
        fetcher._request(URL, 15)
    assert connection.closed is True
    assert parameters[0][:2] == ("university.example", "8.8.8.8")
    assert connection.request_headers["Accept-Encoding"] == "identity"
    assert "Cookie" not in connection.request_headers


def test_dns_elapsed_time_reduces_network_budget(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(web.time, "monotonic", lambda: now[0])

    def resolve(host):
        now[0] += 4
        return "8.8.8.8"

    monkeypatch.setattr(web, "_public_address", resolve)
    remaining = []
    connection = Connection(b"hello")

    def connect(host, address, timeout):
        remaining.append(timeout)
        return connection

    monkeypatch.setattr(web, "_PinnedHTTPSConnection", connect)
    web.PublicWebFetcher(allowed_hosts=HOSTS)._request(URL, 10)
    assert remaining == [6]
    assert connection.timeouts == [6, 6, 6]


def test_dns_overrun_stops_before_network_connection(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(web.time, "monotonic", lambda: now[0])

    def resolve(host):
        now[0] += 20
        return "8.8.8.8"

    monkeypatch.setattr(web, "_public_address", resolve)
    monkeypatch.setattr(
        web, "_PinnedHTTPSConnection", lambda *a: pytest.fail("Connection after deadline")
    )
    with pytest.raises(web.PublicWebError, match="timed out"):
        web.PublicWebFetcher(allowed_hosts=HOSTS)._request(URL, 10)


def test_https_connection_uses_pinned_ip_and_original_hostname_for_tls(monkeypatch):
    requests = []
    raw_socket = object()
    tls_socket = object()

    def create_connection(address, timeout):
        requests.append((address, timeout))
        return raw_socket

    class TLS:
        def wrap_socket(self, connection, server_hostname):
            assert connection is raw_socket
            assert server_hostname == "university.example"
            return tls_socket

    monkeypatch.setattr(web.socket, "create_connection", create_connection)
    connection = web._PinnedHTTPSConnection("university.example", "8.8.8.8", 5)
    connection._context = TLS()
    connection.connect()
    assert requests == [(("8.8.8.8", 443), 5)]
    assert connection.sock is tls_socket


def test_http_success_with_only_access_denial_is_not_source_evidence(monkeypatch):
    denial = b"Request unsuccessful. Incapsula incident ID: 12345-67890"
    fake_requests(monkeypatch, [(200, {"content-type": "text/html"}, b"<p>" + denial + b"</p>")])
    with pytest.raises(web.PublicWebError) as error:
        web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL)
    assert error.value.code == "source_access_denied"
    assert "12345" not in str(error.value)

    article = b"<h1>Admissions help</h1><p>" + denial + b"</p><p>Contact the admissions office.</p>"
    fake_requests(monkeypatch, [(200, {"content-type": "text/html"}, article)])
    assert "Admissions help" in web.PublicWebFetcher(allowed_hosts=HOSTS).fetch(URL).text
