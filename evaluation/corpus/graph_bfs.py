"""Breadth-first search on an unweighted graph."""
from collections import deque


def bfs_order(graph: dict[str, list[str]], start: str) -> list[str]:
    """Visit nodes level by level; in an unweighted graph this finds fewest-edge paths."""
    seen, order, queue = {start}, [], deque([start])
    while queue:
        node = queue.popleft()
        order.append(node)
        for neighbour in graph.get(node, []):
            if neighbour not in seen:
                seen.add(neighbour)
                queue.append(neighbour)
    return order
