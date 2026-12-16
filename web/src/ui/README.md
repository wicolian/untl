# Untl UI v1

The registry renders a small JSON layout using local React components. The Card and Table components are adapted from the shadcn/ui New York v4 registry ([Card](https://ui.shadcn.com/r/styles/new-york-v4/card.json), [Table](https://ui.shadcn.com/r/styles/new-york-v4/table.json)) under [MIT](LICENSE.md). Styles live in registry.css. The review queue, comparison selector, search, summary and action binding are specific to Untl.

Select **Attach data** and include the unique ID column. Choose **Component view** and describe the app. For example, ask for a summary, a supplier approval queue, a side-by-side price comparison and a searchable table. Select a theme in the preview. A preview decision is local and discarded on launch.

To try without calling a model, attach a dataset named Suppliers with the fields below and paste this object into **Use your own HTML or skill JSON**.

```json
{
  "version": "untl/ui-v1",
  "title": "Supplier review",
  "subtitle": "Compare quotes and decide who advances.",
  "source": "Suppliers",
  "key": "id",
  "label": "supplier",
  "fields": ["id", "supplier", "unit_cost", "delivery"],
  "blocks": ["summary", "review", "compare", "table"],
  "theme": "forest"
}
```

A layout selects one dataset, up to eight columns and one to four unique blocks. You can use forest, ink or cobalt. Include the key and label in the selected fields. A review needs unique, nonblank string or safe integer keys. Approve and Decline run a fixed server action on the cloud runtime. The action stores a decision ID and outcome once per record in the current shared or assigned state. An assigned launch requires every recipient to have the columns referenced by this layout. Use separate layouts when recipients need different fields.

A saved skill preserves its field names, display copy and bindings. Review the copy before sharing. Attach compatible data again when reusing a skill. The renderer treats the layout as data, without executing model code. Existing custom HTML apps keep using their sandboxed frame.
