"""Shared IANA timezone normalization and validation helpers."""

from zoneinfo import ZoneInfo

LEGACY_IANA_TIMEZONE_ALIASES: dict[str, str] = {
    "Africa/Asmera": "Africa/Asmara",
    "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
    "America/Catamarca": "America/Argentina/Catamarca",
    "America/Cordoba": "America/Argentina/Cordoba",
    "America/Godthab": "America/Nuuk",
    "America/Indianapolis": "America/Indiana/Indianapolis",
    "America/Jujuy": "America/Argentina/Jujuy",
    "America/Louisville": "America/Kentucky/Louisville",
    "America/Mendoza": "America/Argentina/Mendoza",
    "Asia/Calcutta": "Asia/Kolkata",
    "Asia/Katmandu": "Asia/Kathmandu",
    "Asia/Rangoon": "Asia/Yangon",
    "Asia/Saigon": "Asia/Ho_Chi_Minh",
    "Atlantic/Faeroe": "Atlantic/Faroe",
    "Europe/Kiev": "Europe/Kyiv",
    "Pacific/Enderbury": "Pacific/Kanton",
    "Pacific/Ponape": "Pacific/Pohnpei",
    "Pacific/Truk": "Pacific/Chuuk",
}


def normalize_iana_timezone(
    value: str,
    *,
    empty_message: str = "Múi giờ không được để trống.",
    invalid_message: str = "Múi giờ phải là tên IANA hợp lệ.",
) -> str:
    """Validate an IANA timezone string and canonicalize CLDR legacy aliases."""
    cleaned = value.strip() if isinstance(value, str) else ""
    if not cleaned:
        raise ValueError(empty_message)
    canonical = LEGACY_IANA_TIMEZONE_ALIASES.get(cleaned, cleaned)
    try:
        ZoneInfo(canonical)
    except Exception as exc:  # noqa: BLE001
        raise ValueError(invalid_message) from exc
    return canonical
