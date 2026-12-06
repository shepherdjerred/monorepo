//! Run via scripts/generate-winui-text.ps1 to use the same WinMDs as Reactor's runtime.
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let source = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("expected metadata directory")?,
    );
    let mut builder = windows_bindgen::builder();
    builder.input_default();
    for file in [
        "microsoft.windowsappsdk.winui/metadata/Microsoft.UI.Xaml.winmd",
        "microsoft.windowsappsdk.winui/metadata/Microsoft.UI.Text.winmd",
        "microsoft.windowsappsdk.interactiveexperiences/metadata/10.0.18362.0/Microsoft.UI.winmd",
        "microsoft.windowsappsdk.interactiveexperiences/metadata/10.0.18362.0/Microsoft.Foundation.winmd",
        "microsoft.windowsappsdk.interactiveexperiences/metadata/10.0.18362.0/Microsoft.Graphics.winmd",
    ] {
        builder.input(source.join(file).to_str().ok_or("invalid metadata path")?);
    }
    builder.filters([
        "Microsoft.UI.Xaml.Controls.RichTextBlock.GetPositionFromPoint",
        "Microsoft.UI.Xaml.Controls.RichTextBlock.Blocks",
        "Microsoft.UI.Xaml.Controls.ScrollView.VerticalOffset",
        "Microsoft.UI.Xaml.Controls.ScrollView.ScrollableHeight",
        "Microsoft.UI.Xaml.Documents.TextPointer.GetCharacterRect",
        "Microsoft.UI.Xaml.Documents.TextPointer.GetPositionAtOffset",
        "Microsoft.UI.Xaml.Documents.TextPointer.Offset",
        "Microsoft.UI.Xaml.Documents.TextElement.ContentStart",
        "Microsoft.UI.Xaml.Documents.TextElement.ContentEnd",
        "Microsoft.UI.Xaml.Documents.TextElement.FontSize",
        "Microsoft.UI.Xaml.Documents.Run.Text",
        "Microsoft.UI.Xaml.Documents.Paragraph.Inlines",
        "Microsoft.UI.Xaml.Documents.Span.Inlines",
        "Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChild",
        "Microsoft.UI.Xaml.Media.VisualTreeHelper.GetParent",
        "Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChildrenCount",
        "Microsoft.UI.Xaml.Input.FocusManager.GettingFocus",
        "Microsoft.UI.Xaml.Input.GettingFocusEventArgs.NewFocusedElement",
        "Microsoft.UI.Xaml.UIElement.XamlRoot",
        "Microsoft.UI.Xaml.UIElement.Focus",
        "Microsoft.UI.Xaml.UIElement.TransformToVisual",
        "Microsoft.UI.Xaml.UIElement.UpdateLayout",
        "Microsoft.UI.Xaml.Media.GeneralTransform.TransformPoint",
        "Microsoft.UI.Xaml.XamlRoot.Content",
        "Microsoft.UI.Xaml.Automation.AutomationProperties.GetAutomationId",
    ]);
    let output = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/winui/geometry/bindings.rs");
    std::fs::create_dir_all(output.parent().ok_or("invalid output")?)?;
    builder
        .output(output.to_str().ok_or("invalid output path")?)
        .write();
    Ok(())
}
