"""Sanitized provider failures shared by explicit model routes."""


class ProviderError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(message)
