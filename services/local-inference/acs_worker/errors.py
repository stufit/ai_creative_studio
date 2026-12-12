"""API error type. Every non-2xx body is {"error": {code, retryable, message, correlationId}} (PROTOCOL.md §2)."""
from __future__ import annotations


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, retryable: bool = False, retry_after: int | None = None) -> None:
        super().__init__(f"{code}: {message}")
        self.status = status
        self.code = code
        self.message = message
        self.retryable = retryable
        self.retry_after = retry_after


def unprocessable(code: str, message: str) -> ApiError:
    return ApiError(422, code, message, retryable=False)


def not_found(code: str, message: str) -> ApiError:
    return ApiError(404, code, message, retryable=False)
