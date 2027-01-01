<?php

declare(strict_types=1);

// The PHP layout CI enforces through scripts/php-format.ts. The rule set is
// named by version so a formatter upgrade cannot change the rules silently, and
// risky rules, which may change behaviour, are off.
$finder = PhpCsFixer\Finder::create()
    ->in(__DIR__)
    ->exclude(['dist', 'node_modules'])
    ->append([__FILE__]);

return new PhpCsFixer\Config()
    ->setRiskyAllowed(false)
    ->setUsingCache(false)
    ->setRules([
        '@PER-CS3x0' => true,
        'no_unused_imports' => true,
        'ordered_imports' => true,
    ])
    ->setFinder($finder);
