from app.core import Engine, add
from . import util


async def fetch(n: int = 1) -> int:
    return add(n, 1)


def run() -> None:
    print(util.helper(str(Engine().run())))
