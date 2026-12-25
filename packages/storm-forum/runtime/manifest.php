<?php

declare(strict_types=1);

// Both runtimes validate the same neutral licensed dependency policy. Product
// content remains owned by this package; duplicate dependency pins fail closed.
if (!class_exists(\Storm\Forum\Service\RequiredFile::class)) {
    require_once __DIR__ . '/../addon/Storm/Forum/Service/RequiredFile.php';
}

return static function (
    string $productPath = '/opt/storm-forum/config/forum.json',
    string $policyPath = '/app/packages/ops-model/src/forum-bundle-policy.json',
): array {
    $product = \Storm\Forum\Service\RequiredFile::jsonArray($productPath);
    $policy = \Storm\Forum\Service\RequiredFile::jsonArray($policyPath);
    if (($product['schemaVersion'] ?? null) !== 1 || ($policy['schemaVersion'] ?? null) !== 1
        || array_key_exists('xenforoVersion', $product) || array_key_exists('vendorDependencies', $product)
        || !is_string($policy['xenforoVersion'] ?? null) || !preg_match('/^\d+\.\d+\.\d+$/D', $policy['xenforoVersion'])
        || !is_array($policy['vendorDependencies'] ?? null) || count($policy['vendorDependencies']) !== 2) {
        throw new RuntimeException("Invalid or duplicated licensed dependency policy in {$productPath} or {$policyPath}");
    }
    $keys = array_keys($policy);
    sort($keys);
    if ($keys !== ['schemaVersion', 'vendorDependencies', 'xenforoVersion']) {
        throw new RuntimeException("Unknown licensed policy fields in {$policyPath}");
    }
    $modes = [];
    $paths = [];
    $names = [];
    foreach ($policy['vendorDependencies'] as $dependency) {
        if (!is_array($dependency)) {
            throw new RuntimeException("Invalid licensed dependency in {$policyPath}");
        }
        $fields = array_keys($dependency);
        sort($fields);
        if ($fields !== ['key', 'kind', 'mode', 'path', 'sha256', 'version'] || ($dependency['kind'] ?? null) !== 'style'
            || !in_array($dependency['mode'] ?? null, ['light', 'dark'], true)
            || !is_string($dependency['key'] ?? null) || !preg_match('/^[a-z][a-z-]+$/D', $dependency['key'])
            || !is_string($dependency['version'] ?? null) || !preg_match('/^\d+\.\d+\.\d+$/D', $dependency['version'])
            || !is_string($dependency['path'] ?? null) || !preg_match('/^vendor\/[a-z][\w.-]+\.zip$/D', $dependency['path'])
            || !is_string($dependency['sha256'] ?? null) || !preg_match('/^[a-f0-9]{64}$/D', $dependency['sha256'])
            || in_array($dependency['mode'], $modes, true) || in_array($dependency['path'], $paths, true) || in_array($dependency['key'], $names, true)) {
            throw new RuntimeException("Invalid or repeated licensed dependency in {$policyPath}");
        }
        $modes[] = $dependency['mode'];
        $paths[] = $dependency['path'];
        $names[] = $dependency['key'];
    }
    return array_replace($product, $policy);
};
