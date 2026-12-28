<?php $rules = pet_sketch_rules($pdo, api_clock()); ?>
<div class="panel" style="grid-column:1/-1">
<h2>接力棒数</h2>
<p>当前题目（<?= admin_page_escape($rules['day']) ?>）有 <?= $rules['today'] ?> 棒作画，最后 1 棒猜词。<?= $rules['locked'] ? '今日棒数已锁定。' : '' ?></p>
<form method="post">
<input type="hidden" name="operation" value="sketch_rules_save">
<input type="hidden" name="panel" value="sketch">
<input type="hidden" name="csrf" value="<?= admin_page_escape($csrf) ?>">
<label class="field">作画棒数<input type="number" name="drawing_turns" min="1" max="20" step="1" value="<?= $rules['default'] ?>" required></label>
<p class="muted">每天上午 11:00 开题（北京时间）。首棒领取前保存，当前题目立即生效。已有猫咪领取后，改动从下次开题生效。</p>
<p class="muted">使用五棒以外的配置时，参与者需要更新客户端。</p>
<button type="submit">保存棒数</button>
</form>
</div>
