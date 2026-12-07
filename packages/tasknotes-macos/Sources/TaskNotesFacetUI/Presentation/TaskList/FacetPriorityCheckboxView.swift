import SwiftUI
import TaskNotesKit

/// Priority-tinted circular completion control shared across task rows, Kanban cards, and inspector.
internal struct FacetPriorityCheckboxView: View {
    let priority: Priority
    let isChecked: Bool
    let baseSize: CGFloat

    @ScaledMetric private var scaledSize: CGFloat
    @State private var hovering = false
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    init(
        priority: Priority,
        isChecked: Bool,
        size: CGFloat = FacetNativeStyle.checkboxSize
    ) {
        self.priority = priority
        self.isChecked = isChecked
        self.baseSize = size
        _scaledSize = ScaledMetric(wrappedValue: size, relativeTo: .body)
    }

    private var effectiveSize: CGFloat {
        min(max(scaledSize, baseSize), baseSize * 1.65)
    }

    private var ringColor: Color {
        FacetNativeStyle.priorityColor(priority)
    }

    private var checkedFillColor: Color {
        FacetNativeStyle.checkboxCheckedColor(for: priority)
    }

    private var hoverDuration: Double {
        FacetNativeStyle.tokens.motion.milliseconds.hover / 1_000
    }

    private var fillDuration: Double {
        FacetNativeStyle.tokens.motion.milliseconds.checkboxFill / 1_000
    }

    var body: some View {
        let renderSize = effectiveSize
        let glyph = ZStack {
            Circle()
                .fill(
                    isChecked
                        ? checkedFillColor
                        : ringColor.opacity(FacetNativeStyle.priorityTintOpacity)
                )
                .overlay {
                    if !isChecked {
                        Circle()
                            .strokeBorder(ringColor, lineWidth: 2)
                    }
                }
                .animation(
                    reducedMotion ? nil : .easeOut(duration: fillDuration),
                    value: isChecked
                )

            if isChecked {
                Image(systemName: "checkmark")
                    .font(.system(size: renderSize * 0.52, weight: .bold))
                    .foregroundStyle(FacetNativeStyle.color(FacetDesignTokens.light.surfaces.check))
            } else {
                #if os(macOS)
                    Image(systemName: "checkmark")
                        .font(.system(size: renderSize * 0.48, weight: .bold))
                        .foregroundStyle(ringColor.opacity(0.65))
                        .opacity(hovering ? 1 : 0)
                        .animation(
                            reducedMotion ? nil : .easeOut(duration: hoverDuration),
                            value: hovering
                        )
                #endif
            }
        }
        .frame(width: renderSize, height: renderSize)
        #if os(macOS)
            .onHover { hovering = $0 }
        #endif

        if reducedMotion {
            glyph
        } else {
            glyph.phaseAnimator(
                [1.0, FacetNativeStyle.tokens.motion.checkboxSpring.peakScale, 1.0],
                trigger: isChecked
            ) { content, phase in
                content.scaleEffect(phase)
            } animation: { _ in
                .interpolatingSpring(
                    stiffness: FacetNativeStyle.tokens.motion.checkboxSpring.stiffness,
                    damping: FacetNativeStyle.tokens.motion.checkboxSpring.damping
                )
            }
        }
    }
}
