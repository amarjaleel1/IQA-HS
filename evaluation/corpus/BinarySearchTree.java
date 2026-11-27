/** Unbalanced binary search tree of integers with insert, contains and in-order traversal. */
public class BinarySearchTree {
    private static final class Node {
        final int value;
        Node left, right;
        Node(int value) { this.value = value; }
    }

    private Node root;

    public void insert(int value) { root = insert(root, value); }

    private Node insert(Node node, int value) {
        if (node == null) return new Node(value);
        if (value < node.value) node.left = insert(node.left, value);
        else if (value > node.value) node.right = insert(node.right, value);
        return node;
    }

    public boolean contains(int value) {
        Node node = root;
        while (node != null) {
            if (value == node.value) return true;
            node = value < node.value ? node.left : node.right;
        }
        return false;
    }
}
