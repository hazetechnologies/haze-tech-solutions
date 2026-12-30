// The YouTube examples on /social-media-examples, from our own brands' channels.
// `id` is the YouTube video id (public, embedding allowed); cover = /youtube/<slug>.webp.
export const YOUTUBE_VIDEOS = [
  {
    slug: 'florvania-new-years-drops',
    id: 'HqxSE_HkDUQ',
    brand: 'Florvania',
    title: "8 Strange Things Florida Drops on New Year's Eve",
    text: 'A shrimp, a pineapple, a giant red high heel: eight real midnight drops and where each one came from.',
    seconds: 363,
  },
  {
    slug: 'haze-funding-no-business-credit',
    id: 'M65CPhKgmjM',
    brand: 'Haze Funding',
    title: 'If I Started a Business With No Business Credit Today',
    text: 'Eight practical moves, from separating your finances to building a payment history.',
    seconds: 548,
  },
  {
    slug: 'haze-clips-without-filming-yourself',
    id: 'iR5XGhM46Rk',
    brand: 'Haze Clips',
    title: '7 Ways to Make Videos Without Filming Yourself',
    text: 'Seven ways to make videos with no camera, from old photos to recordings you already own.',
    seconds: 589,
  },
  {
    slug: 'myhazepro-evenings-free',
    id: '7j58c7QX5Mg',
    brand: 'MyHazePro',
    title: "How I'd Find Customers With Only My Evenings Free",
    text: 'An eight-step routine for finding local customers after work.',
    seconds: 511,
  },
  {
    slug: 'hazeseo-one-idea-month',
    id: 'DWYMQ2pDJEM',
    brand: 'HazeSEO',
    title: "How I'd Turn One Idea Into a Month of Content",
    text: 'One customer question becomes a month of articles in seven steps.',
    seconds: 532,
  },
  {
    slug: 'haze-fax-medical-records',
    id: 'ueWGkkX-Wr8',
    brand: 'Haze Fax',
    title: "How to Fax Medical Records: A Patient's Step-by-Step",
    text: 'A short how-to: asking for your records, checking the number and keeping proof.',
    seconds: 254,
  },
]

export const videoCover = (video) => `/youtube/${video.slug}.webp`
export const videoPage = (video) => `https://www.youtube.com/watch?v=${video.id}`
// The no-cookie address: YouTube is only contacted once a visitor opens a video.
export const videoEmbed = (video) => `https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0&playsinline=1`
export const videoLength = (video) => `${Math.floor(video.seconds / 60)}:${String(video.seconds % 60).padStart(2, '0')}`
