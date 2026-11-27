"""Shortest paths in a weighted graph with Dijkstra's algorithm."""
import heapq


def shortest_paths(graph: dict[str, dict[str, float]], source: str) -> dict[str, float]:
    """Return the minimum distance from `source` to every reachable node (non-negative weights)."""
    distances = {source: 0.0}
    queue = [(0.0, source)]
    while queue:
        distance, node = heapq.heappop(queue)
        if distance > distances.get(node, float("inf")):
            continue
        for neighbour, weight in graph.get(node, {}).items():
            candidate = distance + weight
            if candidate < distances.get(neighbour, float("inf")):
                distances[neighbour] = candidate
                heapq.heappush(queue, (candidate, neighbour))
    return distances
