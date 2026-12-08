/**
 * The mark: the twin cobras of the emblem.
 *
 * A terminal cannot show a picture, so logo.png is drawn in braille dots,
 * 52 by 52 of them, and coloured gold where it is printed.
 */

export const LOGO: string[] = [
  "⠀⠀⠀⠀⠀⠀⢀⡠⠤⠒⠚⠉⠉⠉⠉⠑⠒⠦⢄⡀⠀⠀⠀⠀⠀⠀",
  "⠀⠀⠀⠀⡠⠖⢁⢴⠚⡉⡄⣀⡀⠀⣀⢠⢉⡓⠦⡈⠓⢄⠀⠀⠀⠀",
  "⠀⠀⢠⠎⣀⠐⢱⡴⣄⣅⣵⢦⣶⢶⡴⣮⣨⣥⢆⡎⠂⢀⠑⣄⠀⠀",
  "⠀⡰⢃⠊⣠⣴⠄⠿⠿⢛⠩⠅⠀⠀⠨⠍⣙⠿⠿⠡⢦⣄⡑⡌⢆⠀",
  "⢠⠃⡠⢊⣀⣄⠀⣿⡆⢻⠀⠀⠀⠀⠀⠀⡟⢰⣿⠀⣠⣀⡑⢤⠘⡆",
  "⡞⢸⡇⣿⣿⠿⠆⠘⢿⡄⠑⠀⣀⣀⠀⠘⢡⣿⠃⠰⠿⣿⣿⠸⡇⢱",
  "⡇⢸⠀⢠⣶⣿⣿⣧⠈⣷⢀⢺⣿⢿⡗⡀⣼⠁⣼⣿⣿⣶⡄⠀⡇⢸",
  "⢧⠘⡇⢹⡿⠿⠟⣋⠀⢸⣼⠈⡇⢸⠀⣇⡇⠀⣙⠻⠿⢿⡏⢰⠇⡸",
  "⠘⡄⢱⡀⢠⣾⣿⣿⣷⠀⠣⠣⠁⠈⠔⠹⠀⣾⣿⣿⣷⡆⠀⡞⢠⠇",
  "⠀⠱⡀⠣⠈⣩⣭⣭⣤⣄⠀⣀⣀⣀⣀⠀⢠⣤⣭⣭⣍⠁⠜⢀⠎⠀",
  "⠀⠀⠘⢆⠀⠘⢿⣿⣿⣿⢰⣿⣿⣿⣿⡇⣿⣿⣿⡿⠋⠀⡠⠋⠀⠀",
  "⠀⠀⠀⠀⠑⢦⡀⠉⠛⠋⠈⠻⣿⣿⠟⠁⠙⠛⠉⢀⡤⠊⠀⠀⠀⠀",
  "⠀⠀⠀⠀⠀⠀⠈⠑⠲⠤⢄⣀⣀⣀⣀⡠⠤⠖⠊⠁⠀⠀⠀⠀⠀⠀",
]

/** The mark, ready to print. */
export function logoLines(): string[] {
  return LOGO
}
