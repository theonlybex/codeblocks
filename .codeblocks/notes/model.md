# Map rules

- Pure functions only: no `$`, no state. That is what lets the tests call them directly.
- A block that has sub-blocks and no files of its own takes its status from its parts. One broken part makes it broken; one untested part keeps it from green.
- `computeLevel` shows two levels at once: the blocks under the current view and each one's own blocks. Deeper levels need the view moved.
- `connectionsOf` lifts every connection to the top-most block outside the one asked about, so a feature's ties are named at feature level.
- `outsideFocus` passes a file that belongs to a connected block, and a new file in a folder the focused block already uses. Everything else is "outside".
- `featureIndex` deliberately leaves status out, so the instructions only change when the map does.
