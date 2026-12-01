"""Classify TLS material. A working self-signed certificate is not formal acceptance.

Development HTTPS (`docker-compose.tls.yml`, `dev.crt` / `dev.key`) only proves
that nginx can terminate TLS. Formal acceptance requires a mounted or observed
certificate that is not a development or drill stand-in and that verifies
against the platform trust store. This module never prints PEM bodies or
private key bytes. It does not read the private key file.
"""

from __future__ import annotations

import datetime
import hashlib
import shutil
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

# Kept as a real constant so tests can lock the product rule in place.
SELF_SIGNED_IS_FORMAL_ACCEPTANCE = False
DRILL_OU = "EcomFlow-Drill-Stand-In"
_DEV_FILENAMES = {"dev.crt", "dev.key", "dev.pem"}
_MAX_CERT_BYTES = 256 * 1024


class TlsMaterialError(Exception):
    """Raised when certificate material must not be parsed."""


@dataclass(frozen=True)
class TlsAssessment:
    mode: str
    classification: str
    formal_acceptance: bool
    hook_would_open: bool
    self_signed: bool
    drill_stand_in: bool
    development_path: bool
    public_trust: bool
    acceptance_basis: str
    self_signed_is_formal_acceptance: bool
    subject_cn: str
    issuer_cn: str
    not_after: str
    cert_sha256: str
    key_present: bool
    key_mode: str | None
    key_world_readable: bool
    chain_present: bool
    reason: str

    def public_dict(self) -> dict:
        payload = asdict(self)
        payload["self_signed_is_formal_acceptance"] = False
        return payload


def _cn(name: x509.Name) -> str:
    attrs = name.get_attributes_for_oid(NameOID.COMMON_NAME)
    return str(attrs[0].value) if attrs else ""


def _development_path(path: Path | None) -> bool:
    if path is None:
        return False
    if path.name.lower() in _DEV_FILENAMES:
        return True
    parts = {part.lower() for part in path.parts}
    return ".local" in parts and "certs" in parts


def _drill_marked(cert: x509.Certificate, cert_path: Path) -> bool:
    units = cert.subject.get_attributes_for_oid(NameOID.ORGANIZATIONAL_UNIT_NAME)
    if any(str(item.value) == DRILL_OU for item in units):
        return True
    return (cert_path.parent / "DRILL_STAND_IN").is_file()


def _load_certificate(path: Path) -> x509.Certificate:
    data = path.read_bytes()
    if len(data) > _MAX_CERT_BYTES:
        raise TlsMaterialError("certificate file is too large to classify")
    if b"PRIVATE KEY" in data:
        raise TlsMaterialError(
            "certificate file contains a private key; refusing to classify it"
        )
    try:
        return x509.load_pem_x509_certificate(data)
    except Exception as exc:
        raise TlsMaterialError("certificate file could not be parsed") from exc


def _platform_trust(cert_path: Path, chain_path: Path | None) -> bool:
    openssl = shutil.which("openssl")
    if openssl is None:
        return False
    command = [openssl, "verify", "-purpose", "sslserver"]
    if chain_path is not None and chain_path.is_file():
        command.extend(["-untrusted", str(chain_path)])
    command.append(str(cert_path))
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    stdout = result.stdout.strip()
    return result.returncode == 0 and stdout.endswith(": OK")


def _key_meta(path: Path | None) -> tuple[bool, str | None, bool]:
    if path is None or not path.is_file():
        return False, None, False
    mode = path.stat().st_mode & 0o777
    return True, oct(mode), bool(mode & 0o004)


def _blank(
    *,
    mode: str,
    classification: str,
    reason: str,
    development_path: bool = False,
) -> TlsAssessment:
    return TlsAssessment(
        mode=mode,
        classification=classification,
        formal_acceptance=False,
        hook_would_open=False,
        self_signed=False,
        drill_stand_in=False,
        development_path=development_path,
        public_trust=False,
        acceptance_basis="none",
        self_signed_is_formal_acceptance=False,
        subject_cn="",
        issuer_cn="",
        not_after="",
        cert_sha256="",
        key_present=False,
        key_mode=None,
        key_world_readable=False,
        chain_present=False,
        reason=reason,
    )


def assess_tls(
    *,
    mode: str,
    cert_path: str | None,
    key_path: str | None,
    chain_path: str | None,
    trust_verifier=None,
) -> TlsAssessment:
    """Return a redacted assessment. `trust_verifier` is for the unit hook only."""
    normalized = (mode or "").strip().lower().replace("_", "-")
    if normalized in {"", "dev-self-signed", "self-signed", "selfsigned"}:
        return _blank(
            mode=normalized or "undeclared",
            classification="development_self_signed_mode",
            development_path=True,
            reason="开发自签模式不是正式证书验收。通过的自签 HTTPS 不能当作正式证书。",
        )
    if normalized not in {"mounted", "acme"}:
        return _blank(
            mode=normalized,
            classification="unsupported_mode",
            reason="TLS_MODE 只能是 mounted 或 acme。未声明的模式不能回落到开发自签证书。",
        )

    cert = _existing_path(cert_path)
    key = _existing_path(key_path)
    chain = _existing_path(chain_path)
    dev_path = _development_path(cert) or _development_path(key)
    if cert is None or key is None:
        classification = "acme_not_observed" if normalized == "acme" else "paths_missing"
        reason = (
            "ACME 邮箱和域名只说明准备申请证书，不是正式证书已签发或已验收。"
            if normalized == "acme"
            else "正式证书路径未挂载。缺少证书文件不是自签验收，也不能当作正式验收。"
        )
        return _blank(
            mode=normalized,
            classification=classification,
            development_path=dev_path,
            reason=reason,
        )

    try:
        parsed = _load_certificate(cert)
    except TlsMaterialError as exc:
        return _blank(
            mode=normalized,
            classification="unreadable",
            development_path=dev_path,
            reason=str(exc),
        )

    self_signed = parsed.issuer == parsed.subject
    drill = _drill_marked(parsed, cert)
    chain_present = chain is not None and chain.is_file() and chain != cert
    key_present, key_mode, key_world_readable = _key_meta(key)
    if trust_verifier is None:
        public_trust = _platform_trust(cert, chain if chain_present else None)
        basis = "platform_trust" if public_trust else "none"
    else:
        public_trust = bool(trust_verifier(cert, chain if chain_present else None))
        basis = "injected_verifier" if public_trust else "none"

    hook_would_open = bool(
        normalized in {"mounted", "acme"}
        and chain_present
        and public_trust
        and key_present
        and not self_signed
        and not drill
        and not dev_path
        and SELF_SIGNED_IS_FORMAL_ACCEPTANCE is False
    )
    # Injected trust only exercises the predicate. Formal acceptance is platform trust.
    formal = hook_would_open and basis == "platform_trust"
    if self_signed or dev_path:
        classification = "development_self_signed"
        reason = "自签证书或开发证书路径通过检查也不构成正式证书验收。"
    elif drill:
        classification = "drill_stand_in"
        reason = "演练替身证书只证明挂载和分类钩子可用，不是正式证书验收。"
    elif not chain_present:
        classification = "chain_missing"
        reason = "只挂载叶子证书而没有证书链，不能视为正式证书验收。"
    elif formal:
        classification = "formal_platform_trust"
        reason = "证书通过了平台信任库校验。这仍不表示通知、密钥托管或长期存储已经完成。"
    else:
        classification = "mounted_untrusted"
        reason = "已挂载非自签证书，但没有通过平台信任库校验，不能视为正式证书验收。"

    not_after_dt = getattr(parsed, "not_valid_after_utc", parsed.not_valid_after)
    not_after = not_after_dt.isoformat()
    fingerprint = hashlib.sha256(parsed.public_bytes(serialization.Encoding.DER)).hexdigest()
    return TlsAssessment(
        mode=normalized,
        classification=classification,
        formal_acceptance=formal,
        hook_would_open=hook_would_open,
        self_signed=self_signed,
        drill_stand_in=drill,
        development_path=dev_path,
        public_trust=public_trust,
        acceptance_basis=basis,
        self_signed_is_formal_acceptance=False,
        subject_cn=_cn(parsed.subject),
        issuer_cn=_cn(parsed.issuer),
        not_after=not_after,
        cert_sha256=fingerprint,
        key_present=key_present,
        key_mode=key_mode,
        key_world_readable=key_world_readable,
        chain_present=chain_present,
        reason=reason,
    )


def _existing_path(value: str | None) -> Path | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    path = Path(text)
    if not path.is_absolute() or not path.is_file():
        return None
    return path


def _name(common_name: str, *, drill: bool) -> x509.Name:
    attributes: list[x509.NameAttribute] = [
        x509.NameAttribute(NameOID.COMMON_NAME, common_name)
    ]
    if drill:
        attributes.append(x509.NameAttribute(NameOID.ORGANIZATIONAL_UNIT_NAME, DRILL_OU))
    return x509.Name(attributes)


def _write_key(path: Path, key) -> None:
    path.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    path.chmod(0o600)


def _sign(builder: x509.CertificateBuilder, key) -> x509.Certificate:
    now = datetime.datetime.now(datetime.timezone.utc)
    return (
        builder.serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=2))
        .sign(key, hashes.SHA256())
    )


def write_self_signed_stand_in(directory: Path) -> dict[str, str]:
    """Write a development-shaped stand-in. Callers must not treat it as formal."""
    directory.mkdir(parents=True, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = _name("localhost", drill=True)
    cert = _sign(
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True),
        key,
    )
    cert_path = directory / "dev.crt"
    key_path = directory / "dev.key"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    _write_key(key_path, key)
    (directory / "DRILL_STAND_IN").write_text(
        "tls drill stand-in; not formal acceptance\n", encoding="utf-8"
    )
    return {"cert": str(cert_path), "key": str(key_path), "chain": ""}


def write_chained_stand_in(directory: Path, *, drill: bool = True) -> dict[str, str]:
    """Write a locally signed leaf. Drill material is labeled and is not formal."""
    directory.mkdir(parents=True, exist_ok=True)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_subject = _name("EcomFlow Hook CA" if not drill else "EcomFlow Drill CA", drill=drill)
    ca_cert = _sign(
        x509.CertificateBuilder()
        .subject_name(ca_subject)
        .issuer_name(ca_subject)
        .public_key(ca_key.public_key())
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True),
        ca_key,
    )
    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf_subject = _name("hook.invalid" if not drill else "drill.invalid", drill=drill)
    leaf = _sign(
        x509.CertificateBuilder()
        .subject_name(leaf_subject)
        .issuer_name(ca_subject)
        .public_key(leaf_key.public_key())
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True),
        ca_key,
    )
    cert_path = directory / ("leaf.pem" if not drill else "stand-in.crt")
    key_path = directory / ("leaf.key" if not drill else "stand-in.key")
    chain_path = directory / "chain.pem"
    cert_path.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    chain_path.write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
    _write_key(key_path, leaf_key)
    if drill:
        (directory / "DRILL_STAND_IN").write_text(
            "tls drill stand-in; not formal acceptance\n", encoding="utf-8"
        )
    return {"cert": str(cert_path), "key": str(key_path), "chain": str(chain_path)}
