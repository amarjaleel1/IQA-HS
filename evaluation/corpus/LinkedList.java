/** Singly linked list of strings with add-to-front and linear search. */
public class LinkedList {
    private static final class Node {
        final String value;
        final Node next;
        Node(String value, Node next) { this.value = value; this.next = next; }
    }

    private Node head;
    private int size;

    public void addFirst(String value) {
        head = new Node(value, head);
        size++;
    }

    public boolean contains(String value) {
        for (Node node = head; node != null; node = node.next) {
            if (node.value.equals(value)) return true;
        }
        return false;
    }

    public int size() { return size; }
}
