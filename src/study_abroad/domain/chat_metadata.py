"""Small, non-authoritative presentation metadata for saved conversations."""


def conversation_title(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    plain = " ".join("".join(c if c.isprintable() else " " for c in value).split())
    plain = plain.strip('"\'` ')
    return plain[:80].rstrip() if plain else None
