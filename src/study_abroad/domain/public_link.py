"""Validate applicant-visible links without making a network request."""

from ipaddress import ip_address
from typing import Annotated

from pydantic import AfterValidator, HttpUrl


def public_link(url: HttpUrl) -> bool:
    host = (url.host or "").rstrip(".")
    if url.scheme != "https" or url.username or url.password:
        return False
    if host == "localhost" or host.endswith((".localhost", ".local")) or "." not in host:
        return False
    try:
        return ip_address(host.strip("[]")).is_global
    except ValueError:
        return True


def require_public_link(url: HttpUrl) -> HttpUrl:
    if not public_link(url):
        raise ValueError("Use a public HTTPS link without credentials.")
    return url


type PublicSourceLink = Annotated[HttpUrl, AfterValidator(require_public_link)]
