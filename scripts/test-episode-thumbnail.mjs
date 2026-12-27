import assert from "node:assert/strict";
import { episodeThumbnailPosition } from "../server/episode-thumbnail.mjs";
for (const duration of [1, 10, 60, 300, 1200, 2400, 3600]) {
    const position = episodeThumbnailPosition(duration, 6);
    assert.ok(position >= 0 && position < duration * .7);
    if (duration >= 1200) assert.ok(position >= 150);
}
assert.notEqual(episodeThumbnailPosition(2400,5),episodeThumbnailPosition(2400,6));
assert.equal(episodeThumbnailPosition(undefined),180);
console.log("Miniaturas: abertura evitada, variação entre episódios e vídeos curtos verificados.");
