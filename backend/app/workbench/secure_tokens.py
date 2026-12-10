"""Encrypt external provider tokens before persistence."""

from __future__ import annotations

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from app.config import get_settings, oauth_fernet_keys

settings = get_settings()


def _fernet() -> Fernet | MultiFernet:
    if settings.oauth_token_encryption_key.strip() or settings.oauth_token_decryption_keys.strip():
        return MultiFernet(oauth_fernet_keys(settings.oauth_token_encryption_key, settings.oauth_token_decryption_keys))
    # Development fallback. Production validation requires an explicit key.
    digest = hashlib.sha256(
        f"ecomflow-local:{settings.database_url}".encode("utf-8")
    ).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_external_token(token: str) -> str:
    return _fernet().encrypt(token.encode("utf-8")).decode("utf-8")


def decrypt_external_token(encrypted: str) -> str:
    try:
        return _fernet().decrypt(encrypted.encode("utf-8")).decode("utf-8")
    except (InvalidToken, ValueError) as exc:
        raise ValueError("外部访问令牌无法解密，请重新授权") from exc
