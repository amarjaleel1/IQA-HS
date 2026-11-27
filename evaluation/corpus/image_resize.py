"""Create thumbnails while keeping the aspect ratio."""


def fit_within(width: int, height: int, max_side: int) -> tuple[int, int]:
    """Scale (width, height) so the longer side equals max_side."""
    if width <= max_side and height <= max_side:
        return width, height
    scale = max_side / max(width, height)
    return max(1, round(width * scale)), max(1, round(height * scale))


def thumbnail_sizes(width: int, height: int) -> dict[str, tuple[int, int]]:
    return {name: fit_within(width, height, side) for name, side in {"small": 128, "medium": 512}.items()}
